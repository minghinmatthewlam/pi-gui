import { randomUUID } from "node:crypto";
import { copyFile, mkdir, readFile, readdir, rm, stat } from "node:fs/promises";
import path from "node:path";
import {
  backgroundImageMimeTypeForName,
  MAX_BACKGROUND_IMAGE_BYTES,
  type BackgroundImageFileRef,
} from "../src/background-image";
import type { BackgroundImageSourcePayload } from "../src/ipc";

/** Copies live next to the other per-profile app data, never next to the source. */
const BACKGROUND_IMAGE_DIRNAME = "background-image";
/** Stored names are generated here; anything else is treated as tampering. */
const STORED_NAME_PATTERN = /^[0-9a-f-]{36}\.[a-z0-9]+$/;

export class BackgroundImageFileStore {
  private readonly directory: string;

  constructor(userDataDir: string) {
    this.directory = path.join(userDataDir, BACKGROUND_IMAGE_DIRNAME);
  }

  /**
   * Copy a user-picked image into the profile so the setting never depends on
   * the original file staying put. Throws for unsupported, empty, or oversized
   * files; the caller surfaces the message in the Appearance section.
   */
  async save(sourcePath: string): Promise<BackgroundImageFileRef> {
    const mimeType = backgroundImageMimeTypeForName(sourcePath);
    if (!mimeType) {
      throw new Error("Choose a PNG, JPEG, WebP, or GIF image.");
    }
    const stats = await stat(sourcePath).catch(() => undefined);
    if (!stats?.isFile()) {
      throw new Error("That file can no longer be read.");
    }
    if (stats.size === 0) {
      throw new Error("That image file is empty.");
    }
    if (stats.size > MAX_BACKGROUND_IMAGE_BYTES) {
      throw new Error("Background images must be smaller than 10 MB.");
    }

    await mkdir(this.directory, { recursive: true });
    const extension = path.extname(sourcePath).toLowerCase();
    const storedName = `${randomUUID()}${extension}`;
    await copyFile(sourcePath, this.filePath(storedName));
    await this.pruneExcept(storedName);

    return {
      name: path.basename(sourcePath),
      storedName,
      mimeType,
      sizeBytes: stats.size,
    };
  }

  async read(ref: BackgroundImageFileRef): Promise<BackgroundImageSourcePayload | null> {
    if (!STORED_NAME_PATTERN.test(ref.storedName)) {
      return null;
    }
    try {
      const buffer = await readFile(this.filePath(ref.storedName));
      return { mimeType: ref.mimeType, data: buffer.toString("base64") };
    } catch {
      // Pruned or manually deleted copy: the renderer falls back to "missing"
      // instead of failing the whole state load.
      return null;
    }
  }

  async remove(storedName: string): Promise<void> {
    if (!STORED_NAME_PATTERN.test(storedName)) {
      return;
    }
    await rm(this.filePath(storedName), { force: true });
  }

  private async pruneExcept(storedName: string): Promise<void> {
    let entries: string[];
    try {
      entries = await readdir(this.directory);
    } catch {
      return;
    }
    await Promise.all(
      entries
        .filter((entry) => entry !== storedName && STORED_NAME_PATTERN.test(entry))
        .map((entry) => rm(this.filePath(entry), { force: true })),
    );
  }

  private filePath(storedName: string): string {
    return path.join(this.directory, storedName);
  }
}
