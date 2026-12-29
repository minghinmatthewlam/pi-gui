import { lstat, open, readFile, realpath, stat, writeFile } from "node:fs/promises";
import { isAbsolute, join, relative, resolve } from "node:path";
import { writeJsonFileAtomic } from "@pi-gui/catalogs/node/atomic-write";
import { listSearchableProjectFiles, searchableProjectFile } from "./project-search-files.js";
import { codeChunks, RankedCodeIndex, type CodeChunk } from "./project-search-ranking.js";

interface FileRecord {
  fingerprint: string;
  text: string;
  chunks: CodeChunk[];
}
interface SearchLimits {
  maxFiles?: number;
  maxBytes?: number;
  maxChunks?: number;
  persist?: boolean;
}
export interface ProjectSearchStats {
  bytesRead: number;
  files: number;
  chunks: number;
  sourceBytes: number;
  updatedFiles: number;
  reusedFiles: number;
  removedFiles: number;
  skippedFiles: number;
  partial: boolean;
  generation: number;
  cache: "new" | "memory" | "disk";
  cacheStored: boolean;
  enumerator: string;
  checkedAt: string;
  limits: { files: number; sourceBytes: number; chunks: number };
}

const CACHE_VERSION = 1;
const MAX_FILE_BYTES = 200 * 1024;

/** Read only the inspected size; a concurrent growth is rejected by the caller's post-read stat. */
async function readSource(path: string, size: number, signal: AbortSignal): Promise<Buffer> {
  signal.throwIfAborted();
  const file = await open(path, "r");
  try {
    const buffer = Buffer.alloc(size);
    let offset = 0;
    while (offset < size) {
      signal.throwIfAborted();
      const result = await file.read(buffer, offset, Math.min(64 * 1024, size - offset), offset);
      if (!result.bytesRead) break;
      offset += result.bytesRead;
    }
    signal.throwIfAborted();
    return buffer.subarray(0, offset);
  } finally {
    await file.close();
  }
}

/**
 * Lexicographic order groups one top-level folder before the next. Slicing the first N
 * paths above the cap can omit whole trees (for example `tests/` after a large `src/`).
 * Round-robin by top-level folder keeps a deterministic sample across the repository.
 */
export function selectIndexedPaths(paths: readonly string[], limit: number): string[] {
  const max = Math.max(0, Math.floor(limit));
  if (!Number.isFinite(max) || max === 0) return [];
  if (paths.length <= max) return [...paths];
  const buckets = new Map<string, string[]>();
  for (const path of paths) {
    const slash = path.indexOf("/");
    const folder = slash === -1 ? "" : path.slice(0, slash);
    const bucket = buckets.get(folder);
    if (bucket) bucket.push(path);
    else buckets.set(folder, [path]);
  }
  const rounds = Math.max(...[...buckets.values()].map((bucket) => bucket.length));
  const selected: string[] = [];
  for (let index = 0; index < rounds && selected.length < max; index += 1) {
    for (const bucket of buckets.values()) {
      const path = bucket[index];
      if (path !== undefined) selected.push(path);
      if (selected.length >= max) break;
    }
  }
  return selected;
}

export class ProjectSearchIndex {
  private files = new Map<string, FileRecord>();
  private ranking = new RankedCodeIndex([]);
  private loaded = false;
  private queue: Promise<unknown> = Promise.resolve();
  private generation = 0;
  private persisted = false;
  private readonly limits;
  constructor(
    private readonly root: string,
    private readonly options: SearchLimits = {},
  ) {
    this.limits = {
      files: options.maxFiles ?? 4000,
      sourceBytes: options.maxBytes ?? 8 * 1024 * 1024,
      chunks: options.maxChunks ?? 10000,
    };
  }
  async search(
    query: string,
    options: { detailed?: boolean; force?: boolean; signal?: AbortSignal } = {},
  ) {
    options.signal?.throwIfAborted();
    const job = this.queue
      .catch(() => undefined)
      .then(async () => {
        options.signal?.throwIfAborted();
        const deadline = AbortSignal.timeout(15000);
        const signal = options.signal ? AbortSignal.any([options.signal, deadline]) : deadline;
        const stats = await this.refresh(options.force ?? false, signal);
        return { hits: this.ranking.search(query, options.detailed), stats };
      });
    this.queue = job;
    const signal = options.signal;
    if (!signal) return job;
    return new Promise<Awaited<typeof job>>((resolve, reject) => {
      const onAbort = () => reject(signal.reason ?? new Error("Search aborted"));
      signal.addEventListener("abort", onAbort, { once: true });
      job.then(
        (value) => {
          signal.removeEventListener("abort", onAbort);
          resolve(value);
        },
        (error) => {
          signal.removeEventListener("abort", onAbort);
          reject(error);
        },
      );
      if (signal.aborted) onAbort();
    });
  }
  private async safeCachePath(): Promise<boolean> {
    for (const part of [".pi", ".pi/cache", ".pi/cache/project-search-v1.json"]) {
      try {
        const info = await lstat(join(this.root, part));
        if (
          info.isSymbolicLink() ||
          (part.endsWith(".json") ? !info.isFile() : !info.isDirectory())
        )
          return false;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") return false;
      }
    }
    return true;
  }
  private async loadCache(signal: AbortSignal): Promise<boolean> {
    if (this.options.persist === false || !(await this.safeCachePath())) return false;
    try {
      const path = join(this.root, ".pi", "cache", "project-search-v1.json");
      if ((await stat(path)).size > 20 * 1024 * 1024) return false;
      const parsed: unknown = JSON.parse(await readFile(path, { encoding: "utf8", signal }));
      if (!parsed || typeof parsed !== "object") return false;
      const data = parsed as { version?: unknown; root?: unknown; files?: unknown };
      if (
        data.version !== CACHE_VERSION ||
        data.root !== resolve(this.root) ||
        !Array.isArray(data.files) ||
        data.files.length > this.limits.files
      )
        return false;
      const files = new Map<string, FileRecord>();
      let bytes = 0;
      let chunks = 0;
      for (const raw of data.files as unknown[]) {
        if (!raw || typeof raw !== "object") return false;
        const file = raw as { path?: unknown; fingerprint?: unknown; text?: unknown };
        if (
          typeof file.path !== "string" ||
          !searchableProjectFile(file.path) ||
          typeof file.fingerprint !== "string" ||
          file.fingerprint.length > 150 ||
          typeof file.text !== "string" ||
          file.text.includes("\x00") ||
          Buffer.byteLength(file.text) > MAX_FILE_BYTES
        )
          return false;
        bytes += Buffer.byteLength(file.text);
        if (bytes > this.limits.sourceBytes || files.has(file.path)) return false;
        const parts = codeChunks(file.path, file.text, this.limits.chunks - chunks + 1);
        chunks += parts.length;
        if (chunks > this.limits.chunks) return false;
        files.set(file.path, { fingerprint: file.fingerprint, text: file.text, chunks: parts });
      }
      this.files = files;
      return true;
    } catch {
      signal.throwIfAborted();
      return false;
    }
  }
  /** Inspect a small ordered window; never cache path authorization between searches. */
  private async *metadata(paths: readonly string[], base: string, signal: AbortSignal) {
    const root = resolve(this.root);
    for (let offset = 0; offset < paths.length; offset += 8) {
      signal.throwIfAborted();
      const batch = await Promise.all(
        paths.slice(offset, offset + 8).map(async (path) => {
          try {
            const absolute = resolve(root, path);
            const rel = relative(root, absolute);
            if (isAbsolute(rel) || rel === ".." || rel.startsWith("../") || rel.startsWith("..\\"))
              return;
            const info = await lstat(absolute, { bigint: true });
            signal.throwIfAborted();
            if (!info.isFile() || info.nlink > 1n || info.size > BigInt(MAX_FILE_BYTES)) return;
            const actual = relative(base, await realpath(absolute));
            if (
              isAbsolute(actual) ||
              actual === ".." ||
              actual.startsWith("../") ||
              actual.startsWith("..\\")
            )
              return;
            return { path, absolute, info };
          } catch {
            signal.throwIfAborted();
            return;
          }
        }),
      );
      yield batch;
    }
  }

  private async refresh(force: boolean, signal: AbortSignal): Promise<ProjectSearchStats> {
    const first = !this.loaded;
    const fromDisk = first && !force ? await this.loadCache(signal) : false;
    if (fromDisk) this.persisted = true;
    const listing = await listSearchableProjectFiles(this.root, signal);
    const next = new Map<string, FileRecord>();
    const base = await realpath(this.root);
    let bytes = 0;
    let bytesRead = 0;
    let chunkCount = 0;
    let updated = 0;
    let reused = 0;
    let skipped = Math.max(0, listing.paths.length - this.limits.files);
    for await (const batch of this.metadata(
      selectIndexedPaths(listing.paths, this.limits.files),
      base,
      signal,
    )) {
      let plannedBytes = bytes;
      let plannedReadBytes = bytesRead;
      const load = async (absolute: string, size: number) => {
        try {
          const raw = await readSource(absolute, size, signal);
          bytesRead += raw.length;
          return { ok: true as const, raw };
        } catch (error) {
          return { ok: false as const, error };
        }
      };
      const pending = new Map<string, ReturnType<typeof load>>();
      // Reserve in path order, and read at most one metadata window. Invalid
      // earlier records can free space; those later reads use the serial path below.
      for (const metadata of batch) {
        if (!metadata) continue;
        const size = Number(metadata.info.size);
        if (plannedBytes + size > this.limits.sourceBytes || chunkCount >= this.limits.chunks)
          continue;
        plannedBytes += size;
        const fingerprint = `${metadata.info.size}:${metadata.info.mtimeNs}:${metadata.info.ctimeNs}`;
        if (!force && this.files.get(metadata.path)?.fingerprint === fingerprint) continue;
        if (plannedReadBytes + size > this.limits.sourceBytes * 2) continue;
        plannedReadBytes += size;
        pending.set(metadata.path, load(metadata.absolute, size));
      }
      // Settle all descriptors even if an individual read fails or the caller cancels.
      await Promise.all(pending.values());
      signal.throwIfAborted();
      for (const metadata of batch) {
        signal.throwIfAborted();
        if (!metadata) {
          skipped++;
          continue;
        }
        const { path, absolute, info } = metadata;
        let record: FileRecord;
        let readChanged = false;
        try {
          if (
            bytes + Number(info.size) > this.limits.sourceBytes ||
            chunkCount >= this.limits.chunks
          ) {
            skipped++;
            continue;
          }
          const fingerprint = `${info.size}:${info.mtimeNs}:${info.ctimeNs}`;
          const prior = this.files.get(path);
          if (!force && prior?.fingerprint === fingerprint) {
            record = prior;
          } else {
            let prepared = pending.get(path);
            if (!prepared) {
              if (bytesRead + Number(info.size) > this.limits.sourceBytes * 2) {
                skipped++;
                continue;
              }
              prepared = load(absolute, Number(info.size));
            }
            const read = await prepared;
            if (!read.ok) throw read.error;
            const raw = read.raw;
            if (raw.length > MAX_FILE_BYTES || raw.includes(0)) {
              skipped++;
              continue;
            }
            const after = await lstat(absolute, { bigint: true });
            if (`${after.size}:${after.mtimeNs}:${after.ctimeNs}` !== fingerprint) {
              skipped++;
              continue;
            }
            const text = raw.toString("utf8");
            if (text.split("\n").some((line) => line.length > 4000)) {
              skipped++;
              continue;
            }
            record = {
              fingerprint,
              text,
              chunks: codeChunks(path, text, this.limits.chunks - chunkCount + 1),
            };
            readChanged = true;
          }
        } catch {
          signal.throwIfAborted();
          skipped++;
          continue;
        }
        const size = Buffer.byteLength(record.text);
        if (
          bytes + size > this.limits.sourceBytes ||
          chunkCount + record.chunks.length > this.limits.chunks
        ) {
          skipped++;
          continue;
        }
        next.set(path, record);
        if (readChanged) updated++;
        else reused++;
        bytes += size;
        chunkCount += record.chunks.length;
      }
    }
    signal.throwIfAborted();
    const removed = [...this.files.keys()].filter((path) => !next.has(path)).length;
    const changed = first || force || updated > 0 || removed > 0;
    const ranking = changed
      ? new RankedCodeIndex([...next.values()].flatMap((file) => file.chunks))
      : this.ranking;
    signal.throwIfAborted();
    let stored = this.options.persist !== false && (await this.safeCachePath());
    if ((changed || !this.persisted) && stored) {
      try {
        await writeJsonFileAtomic(join(this.root, ".pi", "cache", "project-search-v1.json"), {
          version: CACHE_VERSION,
          root: resolve(this.root),
          files: [...next].map(([path, file]) => ({
            path,
            fingerprint: file.fingerprint,
            text: file.text,
          })),
        });
        // Keep derived cache out of source control without changing project ignore rules.
        await writeFile(join(this.root, ".pi", "cache", ".gitignore"), "*\n", { flag: "wx" }).catch(
          (error: NodeJS.ErrnoException) => {
            if (error.code !== "EEXIST") throw error;
          },
        );
      } catch {
        stored = false;
      }
    }
    this.persisted = stored;
    if (changed) this.generation++;
    this.files = next;
    this.ranking = ranking;
    this.loaded = true;
    return {
      bytesRead,
      files: next.size,
      chunks: chunkCount,
      sourceBytes: bytes,
      updatedFiles: updated,
      reusedFiles: reused,
      removedFiles: removed,
      skippedFiles: skipped,
      partial: listing.truncated || skipped > 0,
      generation: this.generation,
      cache: fromDisk ? "disk" : first ? "new" : "memory",
      cacheStored: stored,
      enumerator: listing.enumerator,
      checkedAt: new Date().toISOString(),
      limits: this.limits,
    };
  }
}

// At most two recent roots retained. No background daemon or periodic index rebuild.
const shared = new Map<string, ProjectSearchIndex>();
export function sharedProjectSearchIndex(root: string, persist = true): ProjectSearchIndex {
  const normalized = process.platform === "win32" ? resolve(root).toLowerCase() : resolve(root);
  const key = `${normalized}:${persist ? "disk" : "memory"}`;
  const prior = shared.get(key);
  if (prior) {
    shared.delete(key);
    shared.set(key, prior);
    return prior;
  }
  const index = new ProjectSearchIndex(root, { persist });
  shared.set(key, index);
  if (shared.size > 2) shared.delete(shared.keys().next().value!);
  return index;
}
