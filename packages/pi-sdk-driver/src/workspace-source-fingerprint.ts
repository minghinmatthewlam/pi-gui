import { createHash } from "node:crypto";
import { stat } from "node:fs/promises";
import { join } from "node:path";
import {
  listProjectFilesWithNode,
  listSearchableProjectFiles,
  type ProjectFileList,
} from "./project-search-files.js";

/** Source metadata only; unknown coverage fails closed. No file bodies or secrets enter context. */
export async function workspaceSourceFingerprint(root: string): Promise<string | undefined> {
  try {
    let listing: ProjectFileList | undefined;
    try {
      listing = await listSearchableProjectFiles(root);
    } catch {
      listing = undefined;
    }
    // rg/fd are unavailable in some runtimes (notably Electron); a pure-Node walk
    // keeps freshness working instead of silently degrading every command to unknown.
    if (!listing || listing.truncated || listing.paths.length === 0)
      listing = await listProjectFilesWithNode(root);
    if (listing.truncated || listing.paths.length > 4000) return undefined;
    const hash = createHash("sha256");
    for (let start = 0; start < listing.paths.length; start += 32) {
      const rows = await Promise.all(
        listing.paths.slice(start, start + 32).map(async (path) => {
          // A file disappearing between enumeration and stat must not discard the whole
          // fingerprint; record it as missing so the next snapshot can detect the change.
          try {
            const info = await stat(join(root, path), { bigint: true });
            return `${path}\0${info.size}\0${info.mtimeNs}\0${info.ctimeNs}\n`;
          } catch {
            return `${path}\0missing\n`;
          }
        }),
      );
      for (const row of rows) hash.update(row);
    }
    return hash.digest("hex");
  } catch {
    return undefined;
  }
}

/**
 * Fingerprint only the files a note actually depends on. Command lessons usually name one
 * script; hashing the whole project invalidates them after any unrelated build or test run.
 */
export async function workspacePathsFingerprint(
  root: string,
  paths: readonly string[],
): Promise<string | undefined> {
  if (paths.length === 0) return undefined;
  const hash = createHash("sha256");
  for (const path of [...new Set(paths)].sort()) {
    try {
      const info = await stat(join(root, path), { bigint: true });
      hash.update(`${path}\0${info.size}\0${info.mtimeNs}\0${info.ctimeNs}\n`);
    } catch {
      hash.update(`${path}\0missing\n`);
    }
  }
  return hash.digest("hex");
}
