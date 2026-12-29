import { access } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** Match Pi SDK 1.4 file-tool expansion before enforcing the workspace boundary. */
export async function permissionPath(input: string, cwd: string, readVariants = false) {
  let path = input.replace(/[\u00a0\u2000-\u200a\u202f\u205f\u3000]/g, " ");
  if (path.startsWith("@")) path = path.slice(1);
  if (process.platform === "win32" && !path.includes("\\")) {
    const drive = path.match(/^\/(?:mnt\/|cygdrive\/)?([a-z])(?:\/(.*))?$/i);
    if (drive) path = `${drive[1]!.toUpperCase()}:\\${drive[2]?.replaceAll("/", "\\") ?? ""}`;
  }
  if (path === "~") path = homedir();
  else if (path.startsWith("~/") || (process.platform === "win32" && path.startsWith("~\\")))
    path = join(homedir(), path.slice(2));
  else if (path.startsWith("file://")) path = fileURLToPath(path);
  const absolute = resolve(cwd, path);
  if (!readVariants) return absolute;
  // The read tool also tries screenshot spelling variants when the exact path is absent.
  for (const candidate of [
    absolute,
    absolute.replace(/ (AM|PM)\./gi, "\u202f$1."),
    absolute.normalize("NFD"),
    absolute.replace(/'/g, "\u2019"),
    absolute.normalize("NFD").replace(/'/g, "\u2019"),
  ]) {
    try {
      await access(candidate);
      return candidate;
    } catch {
      /* Try the SDK's next spelling. */
    }
  }
  return absolute;
}
