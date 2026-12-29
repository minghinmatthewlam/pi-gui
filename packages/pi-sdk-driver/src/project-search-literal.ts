import { createReadStream } from "node:fs";
import { finished } from "node:stream/promises";
import { lstat, realpath } from "node:fs/promises";
import { isAbsolute, join, relative } from "node:path";
import { createInterface } from "node:readline";
import { listSearchableProjectFiles } from "./project-search-files.js";
import type { SearchHit } from "./project-search-ranking.js";

/** Bounded literal recovery independent of index storage limits; never follows links. */
export async function searchProjectLiteral(root: string, query: string, signal?: AbortSignal) {
  const deadline = AbortSignal.timeout(5000);
  const bounded = signal ? AbortSignal.any([signal, deadline]) : deadline;
  const hits: SearchHit[] = [];
  let scannedFiles = 0;
  try {
    const listing = await listSearchableProjectFiles(root, bounded);
    const base = await realpath(root);
    let bytes = 0;
    let partial = listing.truncated;
    const needle = query.trim().toLowerCase();
    const paths = listing.paths.slice(0, 20000);
    const inspect = (offset: number) =>
      Promise.all(
        paths.slice(offset, offset + 8).map(async (path) => {
          try {
            const absolute = join(base, path);
            const info = await lstat(absolute);
            bounded.throwIfAborted();
            if (
              !info.isFile() ||
              info.isSymbolicLink() ||
              info.nlink > 1 ||
              info.size > 2 * 1024 * 1024
            )
              return { partial: true };
            const rel = relative(base, await realpath(absolute));
            if (isAbsolute(rel) || rel === ".." || rel.startsWith("../") || rel.startsWith("..\\"))
              return { partial: false };
            return { path, absolute, size: info.size, partial: false };
          } catch {
            bounded.throwIfAborted();
            return { partial: true };
          }
        }),
      );
    for (let offset = 0; offset < paths.length; offset += 8) {
      bounded.throwIfAborted();
      const metadata = await inspect(offset);
      const reads: Promise<{ hit?: SearchHit; partial: boolean }>[] = [];
      let budgetReached = false;
      // Reserve bytes in listing order before opening any stream beyond the budget.
      for (const info of metadata) {
        partial ||= info.partial;
        if (info.absolute === undefined || info.path === undefined || info.size === undefined)
          continue;
        if (bytes + info.size > 32 * 1024 * 1024) {
          partial = true;
          budgetReached = true;
          break;
        }
        bytes += info.size;
        const { path, absolute } = info;
        reads.push(
          (async () => {
            try {
              const stream = createReadStream(absolute, { encoding: "utf8", signal: bounded });
              const lines = createInterface({ input: stream, crlfDelay: Infinity });
              let line = 0;
              try {
                for await (const text of lines) {
                  bounded.throwIfAborted();
                  line++;
                  if (text.includes("\x00")) break;
                  const position = text.toLowerCase().indexOf(needle);
                  if (position < 0) continue;
                  return {
                    partial: false,
                    hit: {
                      path,
                      startLine: line,
                      endLine: line,
                      line,
                      section: "literal fallback",
                      snippet: text.slice(Math.max(0, position - 60), position + 180),
                      score: 1,
                      matchedTerms: 1,
                    },
                  };
                }
              } finally {
                lines.close();
                stream.destroy();
                // Settle descriptor closure before another tool can start filesystem work.
                await finished(stream, { cleanup: true }).catch(() => undefined);
              }
              return { partial: false };
            } catch {
              bounded.throwIfAborted();
              return { partial: true };
            }
          })(),
        );
      }
      const completed = await Promise.allSettled(reads);
      bounded.throwIfAborted();
      for (const outcome of completed) {
        if (outcome.status === "rejected") throw outcome.reason;
        const result = outcome.value;
        scannedFiles++;
        partial ||= result.partial;
        if (result.hit) hits.push(result.hit);
        if (hits.length >= 10) {
          return { hits, partial: true, timedOut: false, scannedFiles };
        }
      }
      if (budgetReached) break;
    }
    return {
      hits,
      partial: partial || listing.paths.length > 20000,
      timedOut: false,
      scannedFiles,
    };
  } catch (error) {
    signal?.throwIfAborted();
    if (deadline.aborted) return { hits, partial: true, timedOut: true, scannedFiles };
    throw error;
  }
}
