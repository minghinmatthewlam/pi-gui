import { createHash } from "node:crypto";
import { readFile, readdir, unlink } from "node:fs/promises";
import { join } from "node:path";
import { readJsonWithBackup, writeFileAtomicQueued } from "./atomic-file-write";
import type { ComposerAttachment } from "../../contracts/desktop-state";

/**
 * Windows rejects a file name once the final path plus the atomic writer's
 * `.pid.uuid.tmp` suffix exceeds the 255-character component limit. Leave room
 * for `.json`, `.bak` and that temporary suffix.
 */
const MAX_STORED_NAME_BYTES = 180;
const BASE64_PREFIX = "@b64-";
const HASH_PREFIX = "@sha256-";

export class AttachmentStore {
  private readonly rootDir: string;

  constructor(userDataDir: string) {
    this.rootDir = join(userDataDir, "attachments");
  }

  async read(sessionKey: string): Promise<ComposerAttachment[] | undefined> {
    let corrupted = false;
    for (const path of this.candidatePaths(sessionKey)) {
      const result = await readJsonWithBackup(path);
      if (result.corrupted && !result.recovered) {
        corrupted = true;
        continue;
      }
      if (result.corrupted) {
        console.error(
          `[attachment-store] corrupt entry for "${sessionKey}" in ${this.rootDir} — recovered from backup`,
        );
      }
      if (result.value !== undefined) return decodeStoredAttachments(result.value);
    }
    if (corrupted) {
      throw new Error(
        `Invalid saved attachments at ${this.boundedStorage(sessionKey).path}; original data was retained.`,
      );
    }
    return undefined;
  }

  async write(sessionKey: string, data: readonly ComposerAttachment[]): Promise<void> {
    decodeAttachments(data);
    const storage = this.boundedStorage(sessionKey);
    await writeFileAtomicQueued(
      storage.path,
      `${JSON.stringify(storage.wrapped ? { sessionKey, attachments: data } : data, null, 2)}\n`,
      decodeStoredAttachments,
    );
  }

  async listKeys(): Promise<string[]> {
    let entries: string[];
    try {
      entries = await readdir(this.rootDir);
    } catch (error) {
      if (typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT")
        return [];
      throw error;
    }

    const keys = new Set<string>();
    for (const name of entries) {
      if (!name.endsWith(".json")) {
        continue;
      }
      try {
        keys.add(await this.keyFromStoredFile(name));
      } catch (error) {
        // A single malformed filename must not abort the whole listing; that
        // would silently disable attachment pruning for every key.
        console.error(
          `[attachment-store] skipping malformed filename "${name}" in ${this.rootDir}`,
          error,
        );
      }
    }
    return [...keys];
  }

  async remove(sessionKey: string): Promise<void> {
    for (const path of this.candidatePaths(sessionKey)) {
      // Never prune an entry whose contents we cannot understand.
      const result = await readJsonWithBackup(path);
      if (result.corrupted) {
        throw new Error(
          `Cannot prune corrupt saved attachments at ${path}; original data was retained.`,
        );
      }
      if (result.value !== undefined) decodeStoredAttachments(result.value);
      await this.unlinkIfPresent(path);
      await this.unlinkIfPresent(`${path}.bak`);
    }
  }

  private async unlinkIfPresent(path: string): Promise<void> {
    try {
      await unlink(path);
    } catch (error) {
      if (!(
        typeof error === "object" &&
        error !== null &&
        "code" in error &&
        error.code === "ENOENT"
      ))
        throw error;
    }
  }

  private async keyFromStoredFile(name: string): Promise<string> {
    const base = name.slice(0, -".json".length);
    if (base.startsWith(BASE64_PREFIX)) {
      const encoded = base.slice(BASE64_PREFIX.length);
      const decoded = Buffer.from(encoded, "base64url").toString("utf8");
      if (Buffer.from(decoded, "utf8").toString("base64url") !== encoded) {
        throw new Error("Malformed base64url session key");
      }
      return decoded;
    }
    if (base.startsWith(HASH_PREFIX)) {
      const value = JSON.parse(await readFile(join(this.rootDir, name), "utf8")) as unknown;
      const sessionKey = storedSessionKey(value);
      if (sessionKey === undefined) {
        throw new Error("Hashed attachment file does not record a session key");
      }
      return sessionKey;
    }
    return decodeURIComponent(base);
  }

  /**
   * Keep the historical percent-encoded name while it fits, then use a
   * reversible base64url name, and finally a SHA-256 name with the key stored
   * in the file. The old name stays readable for files written before the
   * bounded scheme.
   */
  private boundedStorage(sessionKey: string): { readonly path: string; readonly wrapped: boolean } {
    const legacyName = `${encodeURIComponent(sessionKey)}.json`;
    if (Buffer.byteLength(legacyName) <= MAX_STORED_NAME_BYTES) {
      return { path: join(this.rootDir, legacyName), wrapped: false };
    }
    const base64Name = `${BASE64_PREFIX}${Buffer.from(sessionKey, "utf8").toString("base64url")}.json`;
    if (Buffer.byteLength(base64Name) <= MAX_STORED_NAME_BYTES) {
      return { path: join(this.rootDir, base64Name), wrapped: false };
    }
    const hash = createHash("sha256").update(sessionKey, "utf8").digest("hex");
    return { path: join(this.rootDir, `${HASH_PREFIX}${hash}.json`), wrapped: true };
  }

  private candidatePaths(sessionKey: string): string[] {
    const bounded = this.boundedStorage(sessionKey).path;
    const legacy = join(this.rootDir, `${encodeURIComponent(sessionKey)}.json`);
    return bounded === legacy ? [bounded] : [bounded, legacy];
  }
}

function storedSessionKey(value: unknown): string | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const record = value as Record<string, unknown>;
  return typeof record.sessionKey === "string" ? record.sessionKey : undefined;
}

export function decodeStoredAttachments(value: unknown): ComposerAttachment[] {
  if (Array.isArray(value)) return decodeAttachments(value);
  if (
    storedSessionKey(value) === undefined ||
    !Array.isArray((value as { attachments?: unknown }).attachments)
  ) {
    throw new Error(
      "Invalid saved attachments: expected an array or a keyed attachment record; original data was retained.",
    );
  }
  const record = value as Record<string, unknown>;
  if (Object.keys(record).some((key) => key !== "sessionKey" && key !== "attachments")) {
    throw new Error("Invalid saved attachments: unsupported field; original data was retained.");
  }
  return decodeAttachments(record.attachments);
}

export function decodeAttachments(value: unknown): ComposerAttachment[] {
  if (!Array.isArray(value))
    throw new Error("Invalid saved attachments: expected an array; original data was retained.");
  return value.map((entry: unknown, index) => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry))
      throw new Error(`Invalid saved attachment at index ${index}.`);
    const item = entry as Record<string, unknown>;
    if (
      typeof item.id !== "string" ||
      typeof item.name !== "string" ||
      typeof item.mimeType !== "string"
    )
      throw new Error(`Invalid saved attachment metadata at index ${index}.`);
    const allowedKeys =
      item.kind === "file"
        ? ["id", "kind", "name", "mimeType", "fsPath", "sizeBytes"]
        : ["id", "kind", "name", "mimeType", "data"];
    if (Object.keys(item).some((key) => !allowedKeys.includes(key)))
      throw new Error(
        `Invalid saved attachment at index ${index}: unsupported field; original data was retained.`,
      );
    const base = { id: item.id, name: item.name, mimeType: item.mimeType };
    if ((item.kind === "image" || item.kind === undefined) && typeof item.data === "string")
      return { ...base, kind: "image", data: item.data };
    if (
      item.kind === "file" &&
      typeof item.fsPath === "string" &&
      (item.sizeBytes === undefined ||
        (typeof item.sizeBytes === "number" &&
          Number.isFinite(item.sizeBytes) &&
          item.sizeBytes >= 0))
    )
      return {
        ...base,
        kind: "file",
        fsPath: item.fsPath,
        ...(typeof item.sizeBytes === "number" ? { sizeBytes: item.sizeBytes } : {}),
      };
    throw new Error(
      `Invalid saved attachment payload at index ${index}; original data was retained.`,
    );
  });
}
