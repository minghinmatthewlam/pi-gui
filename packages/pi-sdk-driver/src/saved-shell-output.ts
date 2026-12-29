import { createHash } from "node:crypto";
import { lstat, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, resolve } from "node:path";

export function shellOutputReference(path: string, text: string) {
  return {
    version: 1,
    path,
    bytes: Buffer.byteLength(text),
    sha256: createHash("sha256").update(text).digest("hex"),
  };
}

/** References come only from the selected branch; never accept an arbitrary caller path. */
export async function readSavedShellOutput(details: unknown): Promise<string | undefined> {
  if (!details || typeof details !== "object" || !("piGuiSavedOutput" in details)) return;
  const ref = details.piGuiSavedOutput as ReturnType<typeof shellOutputReference>;
  if (
    !ref ||
    ref.version !== 1 ||
    typeof ref.path !== "string" ||
    dirname(resolve(ref.path)) !== resolve(tmpdir()) ||
    !/^pi-gui-shell-\d+-[a-f0-9]{8}\.log$/.test(basename(ref.path)) ||
    !Number.isSafeInteger(ref.bytes) ||
    ref.bytes < 0 ||
    ref.bytes > 2 * 1024 * 1024 ||
    !/^[a-f0-9]{64}$/.test(ref.sha256)
  )
    throw new Error("Invalid saved shell output reference.");
  try {
    const stat = await lstat(ref.path);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size !== ref.bytes)
      throw new Error("size/type mismatch");
    const bytes = await readFile(ref.path);
    if (
      bytes.length !== ref.bytes ||
      createHash("sha256").update(bytes).digest("hex") !== ref.sha256
    )
      throw new Error("hash mismatch");
    return bytes.toString("utf8");
  } catch {
    throw new Error(
      "Saved full shell output is missing or changed. The original command was not rerun.",
    );
  }
}
