import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { Readable } from "node:stream";
import { WORKSPACE_MEDIA_SCHEME, workspaceMediaMimeType } from "../../../contracts/workspace-media";
import { resolveExistingWorkspacePath } from "./workspace-paths";

/** Guard against accidental huge local media streams; generous for short screen recordings. */
export const MAX_WORKSPACE_MEDIA_BYTES = 512 * 1024 * 1024;

function notFound(): Response {
  return new Response("Not found", { status: 404 });
}

function parseRange(
  header: string | null,
  total: number,
): { readonly start: number; readonly end: number } | "invalid" | null {
  if (!header) return null;
  if (total <= 0) return "invalid";
  const match = /^bytes=(\d*)-(\d*)$/i.exec(header.trim());
  if (!match) return "invalid";
  const [, rawStart = "", rawEnd = ""] = match;
  if (!rawStart && !rawEnd) return "invalid";
  if (!rawStart) {
    const suffix = Number(rawEnd);
    if (!Number.isSafeInteger(suffix) || suffix <= 0) return "invalid";
    return { start: Math.max(0, total - suffix), end: total - 1 };
  }
  const start = Number(rawStart);
  const end = rawEnd ? Number(rawEnd) : total - 1;
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end)) return "invalid";
  if (start < 0 || start > end || start >= total) return "invalid";
  return { start, end: Math.min(end, total - 1) };
}

/**
 * Serves a workspace audio/video file to the app window over pi-gui-media:// with single-range
 * support so the native media element can seek. Path containment uses the same realpath check as
 * file previews; only known media MIME types are served.
 */
export async function workspaceMediaResponse(
  request: Request,
  getWorkspacePath: (workspaceId: string) => string | undefined,
): Promise<Response> {
  const url = new URL(request.url);
  if (url.protocol !== `${WORKSPACE_MEDIA_SCHEME}:` || url.hostname !== "media") return notFound();
  if (request.method !== "GET" && request.method !== "HEAD") {
    return new Response("Method not allowed", { status: 405, headers: { allow: "GET, HEAD" } });
  }
  let workspaceId = "";
  let filePath = "";
  try {
    const [rawWorkspace, ...rest] = url.pathname.split("/").filter(Boolean);
    workspaceId = decodeURIComponent(rawWorkspace ?? "");
    filePath = rest.map(decodeURIComponent).join("/");
  } catch {
    return notFound();
  }
  if (!workspaceId || !filePath) return notFound();
  const mimeType = workspaceMediaMimeType(filePath);
  if (!mimeType) return new Response("Unsupported media type", { status: 415 });
  const workspacePath = getWorkspacePath(workspaceId);
  if (!workspacePath) return notFound();
  let resolved: string;
  try {
    resolved = await resolveExistingWorkspacePath(workspacePath, filePath);
  } catch {
    return notFound();
  }
  let info;
  try {
    info = await stat(resolved);
  } catch {
    return notFound();
  }
  if (!info.isFile()) return notFound();
  if (info.size > MAX_WORKSPACE_MEDIA_BYTES) {
    return new Response("Media file is too large", { status: 413 });
  }
  const total = info.size;
  const range = parseRange(request.headers.get("range"), total);
  if (range === "invalid") {
    return new Response(null, {
      status: 416,
      headers: { "content-range": `bytes */${total}`, "accept-ranges": "bytes" },
    });
  }
  const start = range?.start ?? 0;
  const end = range?.end ?? Math.max(0, total - 1);
  const length = total === 0 ? 0 : end - start + 1;
  const headers: Record<string, string> = {
    "accept-ranges": "bytes",
    "cache-control": "no-store",
    "content-length": String(length),
    "content-type": mimeType,
    ...(range ? { "content-range": `bytes ${start}-${end}/${total}` } : {}),
  };
  if (request.method === "HEAD" || total === 0) {
    return new Response(null, { status: range ? 206 : 200, headers });
  }
  const stream = createReadStream(resolved, { start, end });
  return new Response(Readable.toWeb(stream) as unknown as ReadableStream, {
    status: range ? 206 : 200,
    headers,
  });
}
