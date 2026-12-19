import { randomUUID } from "node:crypto";
import { copyFile, mkdir, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  backgroundImageExtensionForMimeType,
  backgroundImageMimeTypeForName,
  MAX_BACKGROUND_IMAGE_BYTES,
  type BackgroundImageFileRef,
} from "../../contracts/background-image";
import type { BackgroundImageSourcePayload } from "../../contracts/ipc";

/** Copies live next to the other per-profile app data, never next to the source. */
const BACKGROUND_IMAGE_DIRNAME = "background-image";
/** Stored names are generated here; anything else is treated as tampering. */
const STORED_NAME_PATTERN = /^[0-9a-f-]{36}\.[a-z0-9]+$/;

/**
 * Ceiling for the renderer's decode + re-encode step, which happens in memory:
 * a file this large could take the window down before it ever gets compressed.
 */
export const MAX_COMPRESSIBLE_BACKGROUND_IMAGE_BYTES = 128 * 1024 * 1024;

/** What a picked file looks like before anything is copied into the profile. */
export type BackgroundImageInspection =
  | { readonly kind: "ready"; readonly mimeType: string; readonly sizeBytes: number }
  | {
      readonly kind: "oversized";
      readonly name: string;
      readonly mimeType: string;
      readonly sizeBytes: number;
    };

export class BackgroundImageFileStore {
  private readonly directory: string;

  constructor(userDataDir: string) {
    this.directory = path.join(userDataDir, BACKGROUND_IMAGE_DIRNAME);
  }

  /**
   * Validates a picked file without copying it.
   *
   * A supported but oversized image comes back as `oversized` so the caller can
   * offer a compressed copy instead of failing the pick; unreadable, empty, and
   * absurdly large files still throw, and the caller surfaces the message in the
   * Appearance section.
   */
  async inspect(sourcePath: string): Promise<BackgroundImageInspection> {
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
    if (stats.size > MAX_COMPRESSIBLE_BACKGROUND_IMAGE_BYTES) {
      throw new Error("That image is too large to compress. Choose a smaller file.");
    }
    if (stats.size > MAX_BACKGROUND_IMAGE_BYTES) {
      return {
        kind: "oversized",
        name: path.basename(sourcePath),
        mimeType,
        sizeBytes: stats.size,
      };
    }
    return { kind: "ready", mimeType, sizeBytes: stats.size };
  }

  /**
   * Copy a user-picked image into the profile so the setting never depends on
   * the original file staying put.
   */
  async save(sourcePath: string): Promise<BackgroundImageFileRef> {
    const inspection = await this.inspect(sourcePath);
    if (inspection.kind === "oversized") {
      // The picker offers compression first; this guards direct callers.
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
      mimeType: inspection.mimeType,
      sizeBytes: inspection.sizeBytes,
    };
  }

  /**
   * Store an already-encoded copy — the WebP the renderer compressed a too-large
   * pick into. The stored extension follows `mimeType`, never the source name.
   */
  async saveBytes(options: {
    readonly name: string;
    readonly mimeType: string;
    readonly data: Buffer;
  }): Promise<BackgroundImageFileRef> {
    const extension = backgroundImageExtensionForMimeType(options.mimeType);
    if (!extension) {
      throw new Error("Choose a PNG, JPEG, WebP, or GIF image.");
    }
    if (options.data.length === 0) {
      throw new Error("The compressed image came back empty.");
    }
    if (options.data.length > MAX_BACKGROUND_IMAGE_BYTES) {
      throw new Error("Background images must be smaller than 10 MB.");
    }

    await mkdir(this.directory, { recursive: true });
    const storedName = `${randomUUID()}.${extension}`;
    await writeFile(this.filePath(storedName), options.data);
    await this.pruneExcept(storedName);

    return {
      name: options.name,
      storedName,
      mimeType: options.mimeType,
      sizeBytes: options.data.length,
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
