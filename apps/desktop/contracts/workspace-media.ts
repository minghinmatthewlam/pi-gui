/** Scheme main serves workspace video/audio files on, with Range support for <video>/<audio>. */
export const WORKSPACE_MEDIA_SCHEME = "pi-gui-media";

const VIDEO_MIME_TYPES: Readonly<Record<string, string>> = {
  ".mp4": "video/mp4",
  ".m4v": "video/mp4",
  ".webm": "video/webm",
  ".ogv": "video/ogg",
  ".mov": "video/quicktime",
};

const AUDIO_MIME_TYPES: Readonly<Record<string, string>> = {
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".wave": "audio/wav",
  ".ogg": "audio/ogg",
  ".oga": "audio/ogg",
  ".m4a": "audio/mp4",
  ".aac": "audio/aac",
  ".flac": "audio/flac",
  ".weba": "audio/webm",
};

function extension(filePath: string): string {
  const name = filePath.replace(/\\/g, "/").split("/").at(-1) ?? "";
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(dot).toLowerCase() : "";
}

export function workspaceVideoMimeType(filePath: string): string | undefined {
  return VIDEO_MIME_TYPES[extension(filePath)];
}

export function workspaceAudioMimeType(filePath: string): string | undefined {
  return AUDIO_MIME_TYPES[extension(filePath)];
}

export function workspaceMediaMimeType(filePath: string): string | undefined {
  return workspaceVideoMimeType(filePath) ?? workspaceAudioMimeType(filePath);
}

export function isWorkspaceVideoPath(filePath: string): boolean {
  return workspaceVideoMimeType(filePath) !== undefined;
}

export function isWorkspaceAudioPath(filePath: string): boolean {
  return workspaceAudioMimeType(filePath) !== undefined;
}

export function workspaceMediaUrl(workspaceId: string, filePath: string): string {
  const segments = filePath.replace(/\\/g, "/").split("/").filter(Boolean).map(encodeURIComponent);
  return `${WORKSPACE_MEDIA_SCHEME}://media/${encodeURIComponent(workspaceId)}/${segments.join("/")}`;
}
