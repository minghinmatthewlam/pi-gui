// Links workspace files and directories, with optional line spans. This module
// does not read disk; a click later asks the host to validate the target.

export interface WorkspaceFileLine {
  readonly path: string;
  readonly line?: number;
  readonly endLine?: number;
}

const FILE_LINE_PATTERN = /^(.*?)(?::(\d+)(?:-(\d+)|:(\d+))?|#L(\d+))$/;
const PATH_START = /^[\p{L}\p{N}./_~@]$/u;
const LINE_NUMBER = /^[1-9]\d{0,6}$/;

// Bare website names must not become file buttons. Keep source/document
// extensions (.md, .rs, .cs, etc.) as files; ./ forces a local interpretation.
function webDomainUrl(raw: string): string | null {
  if (
    !/^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+(?:com|org|net|io|dev|ai|app|edu|gov|ru|co|uk|de|fr|us|me|info|biz|online|site|tech|cloud|tools)(?:[/?#]|$)/i.test(
      raw,
    )
  )
    return null;
  try {
    const url = new URL(`https://${raw}`);
    return url.username || url.password ? null : url.href;
  } catch {
    return null;
  }
}

interface MarkdownNode {
  type: string;
  value?: string;
  url?: string;
  children?: MarkdownNode[];
  data?: {
    hProperties?: Record<string, string>;
  };
}

export function parseWorkspaceFileLine(
  raw: string,
  workspacePath: string | null,
  allowSpaces = false,
): WorkspaceFileLine | null {
  const trimmed = raw.trim();
  if (webDomainUrl(trimmed)) return null;
  if (
    !trimmed ||
    (!allowSpaces && /\s/.test(trimmed)) ||
    /[\u0000-\u001f\u007f]/.test(trimmed) ||
    trimmed.includes("://")
  ) {
    return null;
  }
  if (/^(https?|mailto|file):/i.test(trimmed)) {
    return null;
  }

  const match = FILE_LINE_PATTERN.exec(trimmed);
  if (!match) {
    return null;
  }
  const rawPath = match[1];
  const lineText = match[5] ?? match[2];
  const endText = match[3];
  if (!rawPath || rawPath.replace(/^[a-z]:/i, "").includes(":")) {
    return null;
  }
  const line = parseLineNumber(lineText);
  if (line === null) {
    return null;
  }
  const endLine = endText === undefined ? line : parseLineNumber(endText);
  if (endLine === null || endLine < line) {
    return null;
  }

  const relative = toWorkspaceRelative(rawPath, workspacePath);
  if (!relative || !isSafeRelativePath(relative)) {
    return null;
  }
  return { path: relative, line, endLine };
}

export function encodeWorkspaceFileLine(file: WorkspaceFileLine): string {
  return `${file.line ?? 0}:${file.endLine ?? file.line ?? 0}:${encodeURIComponent(file.path)}`;
}

/** Path-only references use the same narrow, host-validated navigation as line links. */
export function parseWorkspacePath(
  raw: string,
  workspacePath: string | null,
  context: "prose" | "explicit" = "prose",
): WorkspaceFileLine | null {
  const withLine = parseWorkspaceFileLine(raw, workspacePath, context === "explicit");
  if (withLine) return withLine;
  const trimmed = raw.trim();
  if (webDomainUrl(trimmed)) return null;
  if (
    !trimmed ||
    (context !== "explicit" && /\s/.test(trimmed)) ||
    /[\u0000-\u001f\u007f]/.test(trimmed) ||
    trimmed.includes("://")
  )
    return null;
  const relative = toWorkspaceRelative(trimmed, workspacePath)?.replace(/\/$/, "");
  if (!relative || !isSafeRelativePath(relative, /[\\/]$/.test(trimmed))) return null;
  // A slash alone also appears in ordinary prose ("model/provider"). Require
  // a filename or an explicit path marker unless Markdown marks the reference.
  const name = relative.split("/").at(-1) ?? "";
  // An extension alone (".unity", "scenes/.cs") has no filename before the dot.
  // Explicit Markdown/code references can still name dotfiles such as .gitignore.
  const filename = /[^.]\.[a-z][a-z0-9]*$/i.test(name);
  const pathMarker = /[\\/]$/.test(trimmed) || /^(?:\.[\\/]|[\\/]|[a-z]:[\\/])/i.test(trimmed);
  if (context === "prose" && !filename && !pathMarker) return null;
  return { path: relative };
}

export function workspaceFileLineFromAnchorProps(props: object): WorkspaceFileLine | null {
  const record = props as { dataWorkspaceFileLine?: unknown; "data-workspace-file-line"?: unknown };
  const encoded = record["data-workspace-file-line"] ?? record.dataWorkspaceFileLine;
  return typeof encoded === "string" ? decodeWorkspaceFileLine(encoded) : null;
}

export function decodeWorkspaceFileLine(value: string | undefined): WorkspaceFileLine | null {
  if (!value) {
    return null;
  }
  const match = /^(\d+):(\d+):(.*)$/.exec(value);
  if (!match) {
    return null;
  }
  const noLine = match[1] === "0" && match[2] === "0";
  const line = noLine ? 0 : parseLineNumber(match[1]);
  const endLine = noLine ? 0 : parseLineNumber(match[2]);
  if (line === null || endLine === null || endLine < line) {
    return null;
  }
  let path: string;
  try {
    path = decodeURIComponent(match[3] ?? "");
  } catch {
    return null;
  }
  if (!isSafeRelativePath(path, noLine)) {
    return null;
  }
  return noLine ? { path } : { path, line, endLine };
}

export function remarkWorkspaceFileLines(workspacePath: string | null) {
  return () => (tree: MarkdownNode) => {
    annotateFileLines(tree, workspacePath);
  };
}

function annotateFileLines(node: MarkdownNode, workspacePath: string | null): void {
  if (node.type === "code" || !node.children) {
    return;
  }
  const next: MarkdownNode[] = [];
  for (const child of node.children) {
    if (child.type === "text" && typeof child.value === "string") {
      const parts = splitProse(child.value, workspacePath);
      // Keep source positions when no file link was added (streaming uses these offsets).
      if (parts.length === 1 && parts[0]?.type === "text") next.push(child);
      else next.push(...parts);
      continue;
    }
    if (child.type === "inlineCode" && typeof child.value === "string") {
      const label = child.value.trim();
      const website = webDomainUrl(label);
      if (website) {
        next.push({ type: "link", url: website, children: [child] });
        continue;
      }
      const file = parseWorkspacePath(label, workspacePath, "explicit");
      if (file) {
        const link = fileLineNode(file, label);
        link.children = [child];
        next.push(link);
      } else {
        next.push(child);
      }
      continue;
    }
    if (child.type === "link" && typeof child.url === "string") {
      const website = webDomainUrl(decodeLinkDestination(child.url));
      if (website) {
        child.url = website;
        next.push(child);
        continue;
      }
      const file = parseWorkspacePath(decodeLinkDestination(child.url), workspacePath, "explicit");
      if (file) {
        child.url = "";
        child.data = {
          ...child.data,
          hProperties: {
            ...child.data?.hProperties,
            dataWorkspaceFileLine: encodeWorkspaceFileLine(file),
          },
        };
      }
      next.push(child);
      continue;
    }
    if (child.type !== "code") {
      annotateFileLines(child, workspacePath);
    }
    next.push(child);
  }
  node.children = next;
}

function splitProse(value: string, workspacePath: string | null): MarkdownNode[] {
  const nodes: MarkdownNode[] = [];
  let cursor = 0;
  for (let index = 0; index < value.length;) {
    const character = value[index] ?? "";
    if (!isBoundary(value, index) || !PATH_START.test(character)) {
      index += 1;
      continue;
    }
    const end = scanTokenEnd(value, index);
    const token = value.slice(index, end);
    const website = webDomainUrl(token);
    const file = parseWorkspacePath(token, workspacePath);
    if (!file && !website) {
      index = Math.max(end, index + 1);
      continue;
    }
    if (index > cursor) {
      nodes.push({ type: "text", value: value.slice(cursor, index) });
    }
    nodes.push(
      website
        ? { type: "link", url: website, children: [{ type: "text", value: token }] }
        : fileLineNode(file!, token),
    );
    cursor = end;
    index = end;
  }
  if (nodes.length === 0) {
    return [{ type: "text", value }];
  }
  if (cursor < value.length) {
    nodes.push({ type: "text", value: value.slice(cursor) });
  }
  return nodes;
}

function fileLineNode(file: WorkspaceFileLine, label: string): MarkdownNode {
  return {
    type: "link",
    url: "",
    children: [{ type: "text", value: label }],
    data: {
      hProperties: {
        dataWorkspaceFileLine: encodeWorkspaceFileLine(file),
      },
    },
  };
}

function decodeLinkDestination(url: string): string {
  const trimmed = url.trim();
  try {
    return decodeURI(trimmed);
  } catch {
    return trimmed;
  }
}

function toWorkspaceRelative(rawPath: string, workspacePath: string | null): string | null {
  const normalized = rawPath.replace(/\\/g, "/");
  let path = normalized.startsWith("./") ? normalized.slice(2) : normalized;
  if (!path.startsWith("/") && !/^[a-z]:\//i.test(path)) {
    return path;
  }
  if (!workspacePath) {
    return null;
  }
  const root = workspacePath.replace(/\\/g, "/").replace(/\/+$/, "");
  const windows = /^[a-z]:\//i.test(root);
  const comparable = windows ? path.toLowerCase() : path;
  const rootComparable = windows ? root.toLowerCase() : root;
  if ((!windows && !root.startsWith("/")) || !comparable.startsWith(`${rootComparable}/`)) {
    return null;
  }
  path = path.slice(root.length + 1);
  return path.startsWith("./") ? path.slice(2) : path;
}

function isSafeRelativePath(relative: string, directory = false): boolean {
  if (
    !relative ||
    relative.startsWith("/") ||
    relative.includes("//") ||
    /[\\:*?<>|#\u0000]/.test(relative)
  ) {
    return false;
  }
  const segments = relative.split("/");
  if (segments.some((segment) => segment === "" || segment === "." || segment === "..")) {
    return false;
  }
  const fileName = segments[segments.length - 1] ?? "";
  const dot = fileName.lastIndexOf(".");
  const extension = dot > 0 ? fileName.slice(dot + 1) : "";
  const hasDirectory = segments.length > 1;
  const extensionOk = /^[A-Za-z][A-Za-z0-9]*$/.test(extension);
  return directory || hasDirectory || extensionOk || /^\.[\w-]+$/.test(fileName);
}

function parseLineNumber(text: string | undefined): number | null {
  if (!text || !LINE_NUMBER.test(text)) {
    return null;
  }
  return Number(text);
}

function isBoundary(text: string, index: number): boolean {
  if (index === 0) {
    return true;
  }
  return /[\s([{"'`<]/.test(text[index - 1] ?? "");
}

function scanTokenEnd(text: string, start: number): number {
  let index = start;
  while (index < text.length && !isTokenStop(text, index)) {
    index += 1;
  }
  return index;
}

function isTokenStop(text: string, index: number): boolean {
  const character = text[index];
  if (!character) {
    return true;
  }
  if (character === ".") {
    const next = text[index + 1];
    if (!next) {
      return true;
    }
    return /[\s)\]}>,"'`;]/.test(next);
  }
  return /[\s)\]}>,"'`;?]/.test(character);
}
