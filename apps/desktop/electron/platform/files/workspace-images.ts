import { open } from "node:fs/promises";
import path from "node:path";
import type { WorkspaceImagePreview } from "../../../contracts/ipc";
import { resolveExistingWorkspacePath } from "./workspace-paths";

/** Upper bound for an image embedded in a markdown reply; keeps IPC payloads and DOM memory bounded. */
export const MAX_WORKSPACE_IMAGE_BYTES = 12 * 1024 * 1024;

const IMAGE_MIME_TYPES: Readonly<Record<string, string>> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
};

export function workspaceImageMimeType(filePath: string): string | undefined {
  return IMAGE_MIME_TYPES[path.extname(filePath).toLowerCase()];
}

function validImageSignature(mimeType: string, bytes: Uint8Array): boolean {
  if (mimeType === "image/png") {
    return (
      bytes.length >= 8 &&
      bytes[0] === 0x89 &&
      bytes[1] === 0x50 &&
      bytes[2] === 0x4e &&
      bytes[3] === 0x47 &&
      bytes[4] === 0x0d &&
      bytes[5] === 0x0a &&
      bytes[6] === 0x1a &&
      bytes[7] === 0x0a
    );
  }
  if (mimeType === "image/jpeg") {
    return bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  }
  if (mimeType === "image/gif") {
    const header = Buffer.from(bytes.subarray(0, 6)).toString("ascii");
    return header === "GIF87a" || header === "GIF89a";
  }
  if (mimeType === "image/webp") {
    return (
      bytes.length >= 12 &&
      Buffer.from(bytes.subarray(0, 4)).toString("ascii") === "RIFF" &&
      Buffer.from(bytes.subarray(8, 12)).toString("ascii") === "WEBP"
    );
  }
  if (mimeType === "image/svg+xml") {
    const head = Buffer.from(bytes.subarray(0, Math.min(bytes.length, 4096)))
      .toString("utf8")
      .replace(/^\uFEFF/, "")
      .trimStart();
    // SVG is shown through <img> (script-disabled); reject HTML/text masquerading as SVG.
    return /^(?:<\?xml[^>]*>\s*)?(?:<!--[\s\S]*?-->\s*)*(?:<!doctype\s+svg[^>]*>\s*)?<svg(?:\s|>)/i.test(
      head,
    );
  }
  return false;
}

/**
 * Reads one workspace image for markdown replies. Path containment follows the same realpath
 * check as file previews, and raster formats must carry their real signature so a text file
 * renamed to .png cannot be loaded as an image.
 */
export async function readWorkspaceImage(
  workspacePath: string,
  filePath: string,
): Promise<WorkspaceImagePreview> {
  const mimeType = workspaceImageMimeType(filePath);
  if (!mimeType) {
    throw new Error("Unsupported image type. Use PNG, JPG, GIF, WEBP or SVG inside the workspace.");
  }
  const resolved = await resolveExistingWorkspacePath(workspacePath, filePath);
  const handle = await open(resolved, "r");
  try {
    const info = await handle.stat();
    if (!info.isFile()) {
      throw new Error("Image path is not a file.");
    }
    if (info.size > MAX_WORKSPACE_IMAGE_BYTES) {
      throw new Error("Image is too large to display (maximum 12 MB).");
    }
    const bytes = await handle.readFile();
    if (bytes.length > MAX_WORKSPACE_IMAGE_BYTES) {
      throw new Error("Image is too large to display (maximum 12 MB).");
    }
    if (!validImageSignature(mimeType, bytes)) {
      throw new Error("File content is not a valid image.");
    }
    return {
      path: filePath,
      mimeType,
      dataUrl: `data:${mimeType};base64,${bytes.toString("base64")}`,
      sizeBytes: bytes.length,
    };
  } finally {
    await handle.close();
  }
}
