import { isWorkspaceImagePath, parseWorkspaceMediaPath } from "./markdown-media";
import { parseWorkspacePath } from "./workspace-file-line";

export type MessageReference =
  | {
      readonly kind: "file";
      readonly path: string;
      readonly label: string;
      readonly line?: number;
      readonly endLine?: number;
    }
  | { readonly kind: "image"; readonly path: string; readonly label: string }
  | { readonly kind: "link"; readonly url: string; readonly label: string };

const MAX_REFERENCES = 12;
const MARKDOWN_LINK = /(!?)\[([^\]]*)\]\(\s*(<[^>]*>|[^)\s]+)(?:\s+["'][^"']*["'])?\s*\)/g;
const INLINE_TOKEN = /`([^`\n]+)`|<((?:https?:\/\/)[^>\s]+)>|([^\s<>()[\]{}"'`]+)/g;

function decodeDestination(raw: string): string {
  let value = raw.trim();
  if (value.startsWith("<") && value.endsWith(">")) value = value.slice(1, -1);
  try {
    return decodeURI(value);
  } catch {
    return value;
  }
}

function trimToken(token: string): string {
  return token
    .replace(/^[*_~]+/, "")
    .replace(/[*_~.,;:!?]+$/, "")
    .trim();
}

function externalUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (!/^https?:\/\//i.test(trimmed)) return null;
  try {
    const url = new URL(trimmed);
    if ((url.protocol !== "http:" && url.protocol !== "https:") || url.username || url.password)
      return null;
    return trimmed;
  } catch {
    return null;
  }
}

function cleanLabel(text: string, fallback: string): string {
  const cleaned = text
    .replace(/[*_`~]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return cleaned || fallback;
}

/**
 * Collects workspace files and media mentioned by an assistant reply so data-table cards can
 * load referenced CSV/TSV/JSON files. Fenced code blocks are ignored; inline code paths count
 * as explicit.
 */
export function extractMessageReferences(
  text: string,
  workspacePath: string | null,
): readonly MessageReference[] {
  const references: MessageReference[] = [];
  const seen = new Set<string>();
  const add = (reference: MessageReference) => {
    if (references.length >= MAX_REFERENCES) return;
    const key =
      reference.kind === "link"
        ? `link:${reference.url}`
        : reference.kind === "image"
          ? `image:${reference.path}`
          : `file:${reference.path}:${reference.line ?? ""}:${reference.endLine ?? ""}`;
    if (seen.has(key)) return;
    seen.add(key);
    references.push(reference);
  };
  const addTarget = (
    raw: string,
    label: string,
    workspace: string | null,
    explicit: boolean,
    image: boolean,
  ) => {
    const destination = decodeDestination(raw);
    if (!destination || destination.startsWith("#")) return;
    const url = externalUrl(destination);
    if (url) {
      add({ kind: "link", url, label: cleanLabel(label, url) });
      return;
    }
    if (image) {
      const media = parseWorkspaceMediaPath(raw, workspace);
      if (media?.kind === "image") {
        add({ kind: "image", path: media.path, label: cleanLabel(label, media.path) });
      } else if (media) {
        add({ kind: "file", path: media.path, label: cleanLabel(label, media.path) });
      }
      return;
    }
    const file = parseWorkspacePath(destination, workspace, explicit ? "explicit" : "prose");
    if (!file) return;
    if (isWorkspaceImagePath(file.path) && file.line === undefined) {
      add({ kind: "image", path: file.path, label: cleanLabel(label, file.path) });
      return;
    }
    add({
      kind: "file",
      path: file.path,
      label: cleanLabel(label, file.path),
      ...(file.line !== undefined ? { line: file.line, endLine: file.endLine } : {}),
    });
  };

  let fence: string | null = null;
  for (const line of text.split(/\r?\n/)) {
    const fenceMatch = /^\s*(`{3,}|~{3,})/.exec(line);
    if (fenceMatch) {
      const marker = fenceMatch[1] ?? "";
      if (!fence) {
        fence = marker[0] ?? "`";
        continue;
      }
      if (marker.startsWith(fence) && /^\s*(?:`{3,}|~{3,})\s*$/.test(line)) {
        fence = null;
        continue;
      }
    }
    if (fence) continue;

    const masked = line.replace(
      MARKDOWN_LINK,
      (_match, bang: string, label: string, dest: string) => {
        addTarget(dest, label, workspacePath, true, bang === "!");
        return " ".repeat(_match.length);
      },
    );

    for (const match of masked.matchAll(INLINE_TOKEN)) {
      const code = match[1];
      const angleUrl = match[2];
      const token = match[3];
      if (code !== undefined) {
        addTarget(code.trim(), code, workspacePath, true, false);
        continue;
      }
      if (angleUrl !== undefined) {
        addTarget(angleUrl, angleUrl, workspacePath, false, false);
        continue;
      }
      if (token === undefined) continue;
      const trimmed = trimToken(token);
      if (!trimmed) continue;
      addTarget(trimmed, trimmed, workspacePath, false, false);
    }
  }
  return references;
}
