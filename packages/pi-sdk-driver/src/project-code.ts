import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { open, readdir, realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import type { ExtensionFactory } from "@earendil-works/pi-coding-agent";
import { listSearchableProjectFiles, searchableProjectFile } from "./project-search-files.js";

/**
 * Language-agnostic, near-zero-memory code navigation: on-demand ripgrep (or a bounded
 * Node fallback), line-based declaration heuristics and a tiny byte-capped LRU cache.
 * No LSP, no grammar per language, no persistent index and no LLM calls.
 */

export type CodeSymbolKind =
  | "class"
  | "interface"
  | "type"
  | "enum"
  | "struct"
  | "trait"
  | "impl"
  | "function"
  | "method"
  | "variable"
  | "module"
  | "macro";

export interface CodeDeclaration {
  readonly name: string;
  readonly kind: CodeSymbolKind;
  readonly line: number;
  readonly column: number;
  readonly signature: string;
}

export interface ProjectCodeOptions {
  readonly rgPath?: string | undefined;
  readonly forceFallback?: boolean | undefined;
  readonly cacheTtlMs?: number | undefined;
  readonly timeoutMs?: number | undefined;
}

export interface CodeToolInput {
  readonly action: string;
  readonly symbol?: string;
  readonly path?: string;
  readonly limit?: number;
  readonly budget_tokens?: number;
  readonly snippet?: boolean;
  readonly steps?: readonly CodeToolInput[];
}

const SKIP_DIRS = [
  ".git",
  ".pi",
  ".artifacts",
  "node_modules",
  "bin",
  "obj",
  "target",
  "dist",
  "build",
  "out",
  "coverage",
  ".venv",
  "venv",
  "__pycache__",
  ".next",
  ".nuxt",
  ".turbo",
  ".cache",
];
const SKIP_GLOBS = SKIP_DIRS.flatMap((name) => [`--glob`, `!**/${name}/**`]);
const EXTRA_GLOBS = [
  "--glob",
  "!**/*.min.js",
  "--glob",
  "!**/*.map",
  "--glob",
  "!**/package-lock.json",
  "--glob",
  "!**/pnpm-lock.yaml",
  "--glob",
  "!**/*.lock",
];

const KIND_BY_KEYWORD: Record<string, CodeSymbolKind> = {
  def: "function",
  fn: "function",
  func: "function",
  function: "function",
  fun: "function",
  sub: "function",
  proc: "function",
  class: "class",
  interface: "interface",
  struct: "struct",
  enum: "enum",
  trait: "trait",
  protocol: "interface",
  record: "struct",
  union: "type",
  type: "type",
  typedef: "type",
  object: "class",
  impl: "impl",
  module: "module",
  namespace: "module",
  macro: "macro",
  macro_rules: "macro",
  const: "variable",
  let: "variable",
  var: "variable",
  val: "variable",
};
const KIND_KEYWORDS = Object.keys(KIND_BY_KEYWORD).sort(
  (left, right) => right.length - left.length,
);
const KEYWORD_RE = new RegExp(`\\b(${KIND_KEYWORDS.join("|")})!?\\s+([A-Za-z_$][\\w$]*)`);
const GO_METHOD_RE = /^func\s+\([^)]*\)\s+([A-Za-z_$][\w$]*)\s*\(/;
const METHOD_RE =
  /^(?:(?:public|private|protected|internal|static|final|abstract|readonly|async|synchronized|virtual|override|extern|inline|constexpr|friend|export|unsafe)\s+)*(?:[A-Za-z_$][\w$<>\[\],.?*&:]*\s+)?([A-Za-z_$][\w$]*)\s*\([^;{}]*\)\s*(?::\s*[^{=;]+)?\{\s*$/;
const ARROW_RE =
  /^([A-Za-z_$][\w$]*)\s*(?::[^=]+)?=\s*(?:async\s*)?(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*=>/;
const CONTROL = new Set([
  "if",
  "for",
  "while",
  "switch",
  "catch",
  "with",
  "return",
  "else",
  "do",
  "try",
  "new",
  "delete",
  "throw",
  "await",
  "yield",
  "case",
  "using",
  "import",
  "from",
  "package",
  "sizeof",
  "typeof",
  "in",
  "is",
  "as",
  "not",
  "and",
  "or",
  "match",
  "assert",
  "raise",
  "print",
  "echo",
  "include",
  "require",
  "define",
]);
const STOP_WORDS = new Set([
  ...CONTROL,
  ...KIND_KEYWORDS,
  "true",
  "false",
  "null",
  "undefined",
  "none",
  "self",
  "this",
  "super",
  "string",
  "number",
  "boolean",
  "void",
  "any",
  "unknown",
  "never",
  "public",
  "private",
  "protected",
  "static",
  "final",
  "abstract",
  "const",
  "readonly",
  "async",
  "override",
  "value",
  "result",
  "error",
  "data",
  "item",
  "items",
  "list",
  "text",
  "name",
  "path",
  "file",
  "files",
  "args",
  "options",
  "props",
  "state",
  "event",
  "callback",
  "then",
  "push",
  "map",
  "filter",
  "length",
  "slice",
  "split",
  "join",
  "test",
  "else",
  "when",
  "where",
  "some",
  "every",
  "catch",
  "finally",
  "console",
  "window",
  "document",
  "process",
  "exports",
  "module",
  "default",
  "object",
  "array",
  "promise",
]);
const EXTRA_CODE_EXT =
  /\\.(?:nim|zig|sol|vhdl|v|sv|erl|hrl|clj|cljs|hs|lhs|ml|mli|fs|fsx|groovy|pl|pm|tcl|awk|tex)$/i;

/** Same secret/lock/minified exclusions as project search, plus extra language extensions. */
function codeFileAllowed(path: string): boolean {
  return searchableProjectFile(path) || EXTRA_CODE_EXT.test(path);
}

const KIND_WEIGHT: Record<CodeSymbolKind, number> = {
  class: 5,
  interface: 5,
  struct: 5,
  trait: 5,
  enum: 5,
  type: 4,
  impl: 4,
  function: 4,
  method: 3,
  module: 3,
  macro: 3,
  variable: 1,
};

/** Language-agnostic declaration extraction from one source line. */
export function extractDeclarations(text: string, maxLines = 2000): CodeDeclaration[] {
  const result: CodeDeclaration[] = [];
  const lines = text.split(/\r?\n/);
  const limit = Math.min(lines.length, maxLines);
  for (let index = 0; index < limit; index += 1) {
    const declaration = declarationAtLine(lines[index] ?? "", index + 1);
    if (declaration) result.push(declaration);
    if (result.length >= 500) break;
  }
  return result;
}

function declarationAtLine(rawLine: string, line: number): CodeDeclaration | undefined {
  const trimmed = rawLine.trim();
  if (!trimmed) return undefined;
  if (
    trimmed.startsWith("//") ||
    trimmed.startsWith("/*") ||
    trimmed.startsWith("*") ||
    trimmed.startsWith("<!--") ||
    trimmed.startsWith('"""') ||
    trimmed.startsWith("'''") ||
    (trimmed.startsWith("#") && !/^#\[/.test(trimmed))
  )
    return undefined;
  const firstWord = trimmed.split(/[\s(:]/, 1)[0] ?? "";
  if (CONTROL.has(firstWord)) return undefined;
  const signature = collapse(trimmed).slice(0, 140);
  const keyword = KEYWORD_RE.exec(trimmed);
  if (keyword) {
    const word = keyword[1] ?? "";
    const name = keyword[2] ?? "";
    const kind = KIND_BY_KEYWORD[word];
    if (kind && name && !CONTROL.has(name) && keyword.index <= 40) {
      return {
        name,
        kind,
        line,
        column: rawLine.indexOf(name) + 1,
        signature,
      };
    }
  }
  const goMethod = GO_METHOD_RE.exec(trimmed);
  if (goMethod?.[1]) {
    return {
      name: goMethod[1],
      kind: "method",
      line,
      column: rawLine.indexOf(goMethod[1]) + 1,
      signature,
    };
  }
  if (!trimmed.startsWith("@")) {
    const method = METHOD_RE.exec(trimmed);
    const name = method?.[1];
    if (name && !CONTROL.has(name)) {
      return {
        name,
        kind: "method",
        line,
        column: rawLine.indexOf(name) + 1,
        signature,
      };
    }
    const arrow = ARROW_RE.exec(trimmed);
    const arrowName = arrow?.[1];
    if (arrowName && !CONTROL.has(arrowName)) {
      return {
        name: arrowName,
        kind: "function",
        line,
        column: rawLine.indexOf(arrowName) + 1,
        signature,
      };
    }
  }
  return undefined;
}

function collapse(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

/** Distinctive identifiers of a file, used as a cheap language-agnostic relation signal. */
export function distinctiveIdentifiers(text: string, limit = 8): string[] {
  const counts = new Map<string, number>();
  const sample = text.slice(0, 200_000);
  const identifier = /[A-Za-z_$][A-Za-z0-9_$]{3,40}/g;
  for (let match = identifier.exec(sample); match; match = identifier.exec(sample)) {
    const value = match[0];
    if (STOP_WORDS.has(value.toLowerCase())) continue;
    counts.set(value, (counts.get(value) ?? 0) + 1);
  }
  const declared = new Set(extractDeclarations(sample).map((item) => item.name));
  const scored = [...counts.entries()]
    .map(([value, count]) => {
      const compound = /[a-z][A-Z]/.test(value) || value.includes("_") || value.length >= 9 ? 3 : 0;
      const bonus = declared.has(value) ? 4 : 0;
      return { value, score: value.length * 0.35 + compound + bonus - Math.log2(count + 1) };
    })
    .sort((left, right) => right.score - left.score || left.value.localeCompare(right.value));
  return scored.slice(0, limit).map((entry) => entry.value);
}

/* ----------------------------- tiny bounded cache ----------------------------- */

interface CacheEntry {
  readonly value: unknown;
  readonly bytes: number;
  readonly expiresAt: number;
}
const cache = new Map<string, CacheEntry>();
let cacheBytes = 0;
let cacheHits = 0;
let cacheMisses = 0;
const MAX_CACHE_ENTRIES = 24;
const MAX_CACHE_BYTES = 192 * 1024;
const DEFAULT_TTL_MS = 20_000;

interface ScanSnapshot {
  readonly matches: RgMatch[];
  readonly truncated: boolean;
  readonly unavailable?: boolean;
}
const scanCache = new Map<string, CacheEntry>();
let scanCacheBytes = 0;
let scanHits = 0;
let scanMisses = 0;
const MAX_SCAN_ENTRIES = 16;
const MAX_SCAN_BYTES = 96 * 1024;
const gitLogCache = new Map<string, CacheEntry>();
let gitLogCacheBytes = 0;
let gitLogCacheHits = 0;
let gitLogCacheMisses = 0;
const MAX_GIT_LOG_ENTRIES = 24;
const MAX_GIT_LOG_BYTES = 64 * 1024;

function scanCacheGet(key: string, ttlMs: number): ScanSnapshot | undefined {
  if (ttlMs <= 0) return undefined;
  const entry = scanCache.get(key);
  if (!entry) {
    scanMisses += 1;
    return undefined;
  }
  if (entry.expiresAt <= Date.now()) {
    scanCache.delete(key);
    scanCacheBytes -= entry.bytes;
    scanMisses += 1;
    return undefined;
  }
  scanHits += 1;
  return entry.value as ScanSnapshot;
}

function scanCacheSet(key: string, value: ScanSnapshot, ttlMs: number): void {
  if (ttlMs <= 0) return;
  // Keep only a compact prefix of matches so the scan cache stays bounded.
  let matches = value.matches.slice(0, 400).map((match) => ({
    ...match,
    text: match.text.length > 220 ? match.text.slice(0, 220) : match.text,
  }));
  let truncated = value.truncated || value.matches.length > matches.length;
  let bytes = JSON.stringify({ matches, truncated }).length;
  while (bytes > MAX_SCAN_BYTES / 2 && matches.length > 0) {
    matches = matches.slice(0, Math.max(1, Math.floor(matches.length / 2)));
    truncated = true;
    bytes = JSON.stringify({ matches, truncated }).length;
  }
  if (bytes > MAX_SCAN_BYTES / 2) return;
  const previous = scanCache.get(key);
  if (previous) {
    scanCache.delete(key);
    scanCacheBytes -= previous.bytes;
  }
  const compact: ScanSnapshot = {
    matches,
    truncated,
    ...(value.unavailable ? { unavailable: true as const } : {}),
  };
  scanCache.set(key, { value: compact, bytes, expiresAt: Date.now() + ttlMs });
  scanCacheBytes += bytes;
  while (scanCache.size > MAX_SCAN_ENTRIES || scanCacheBytes > MAX_SCAN_BYTES) {
    const oldest = scanCache.keys().next().value as string | undefined;
    if (oldest === undefined) break;
    const entry = scanCache.get(oldest);
    scanCache.delete(oldest);
    if (entry) scanCacheBytes -= entry.bytes;
  }
}

function cacheGet<T>(key: string, ttlMs: number): T | undefined {
  if (ttlMs <= 0) return undefined;
  const entry = cache.get(key);
  if (!entry) {
    cacheMisses += 1;
    return undefined;
  }
  if (entry.expiresAt <= Date.now()) {
    cache.delete(key);
    cacheBytes -= entry.bytes;
    cacheMisses += 1;
    return undefined;
  }
  cacheHits += 1;
  return entry.value as T;
}

function cacheSet(key: string, value: unknown, ttlMs: number): void {
  if (ttlMs <= 0) return;
  const bytes = JSON.stringify(value).length;
  if (bytes > MAX_CACHE_BYTES / 3) return;
  const previous = cache.get(key);
  if (previous) {
    cache.delete(key);
    cacheBytes -= previous.bytes;
  }
  cache.set(key, { value, bytes, expiresAt: Date.now() + ttlMs });
  cacheBytes += bytes;
  while (cache.size > MAX_CACHE_ENTRIES || cacheBytes > MAX_CACHE_BYTES) {
    const oldest = cache.keys().next().value as string | undefined;
    if (oldest === undefined) break;
    const entry = cache.get(oldest);
    cache.delete(oldest);
    if (entry) cacheBytes -= entry.bytes;
  }
}

export function codeCacheStats(): {
  entries: number;
  bytes: number;
  hits: number;
  misses: number;
  scanEntries: number;
  scanBytes: number;
  scanHits: number;
  scanMisses: number;
  gitEntries: number;
  gitBytes: number;
  gitHits: number;
  gitMisses: number;
} {
  return {
    entries: cache.size,
    bytes: cacheBytes,
    hits: cacheHits,
    misses: cacheMisses,
    scanEntries: scanCache.size,
    scanBytes: scanCacheBytes,
    scanHits,
    scanMisses,
    gitEntries: gitLogCache.size,
    gitBytes: gitLogCacheBytes,
    gitHits: gitLogCacheHits,
    gitMisses: gitLogCacheMisses,
  };
}

export function clearCodeCaches(): void {
  cache.clear();
  cacheBytes = 0;
  cacheHits = 0;
  cacheMisses = 0;
  scanCache.clear();
  scanCacheBytes = 0;
  scanHits = 0;
  scanMisses = 0;
  gitLogCache.clear();
  gitLogCacheBytes = 0;
  gitLogCacheHits = 0;
  gitLogCacheMisses = 0;
}

/* --------------------------------- ripgrep ---------------------------------- */

interface RgMatch {
  readonly path: string;
  readonly line: number;
  readonly column: number;
  readonly text: string;
}
interface RgScan {
  readonly matches: RgMatch[];
  readonly truncated: boolean;
  readonly unavailable?: boolean;
}
interface RunOptions {
  readonly rgPath?: string | undefined;
  readonly forceFallback?: boolean | undefined;
  readonly signal?: AbortSignal | undefined;
  readonly timeoutMs?: number | undefined;
  readonly maxLines?: number | undefined;
  readonly maxBytes?: number | undefined;
}

type ActionOptions = {
  readonly rgPath?: string | undefined;
  readonly forceFallback?: boolean | undefined;
  readonly cacheTtlMs?: number | undefined;
  readonly timeoutMs?: number | undefined;
  readonly signal?: AbortSignal | undefined;
};

function resolveRipgrep(explicit?: string): string {
  if (explicit) return explicit;
  const envPath = process.env.PI_GUI_RG_PATH;
  if (envPath) return envPath;
  const exe = process.platform === "win32" ? "rg.exe" : "rg";
  const candidates = [
    join(homedir(), ".pi", "agent", "bin", exe),
    ...(process.env.PI_CODING_AGENT_DIR ? [join(process.env.PI_CODING_AGENT_DIR, "bin", exe)] : []),
  ];
  for (const candidate of candidates) if (existsSync(candidate)) return candidate;
  return exe;
}

function runRipgrep(root: string, args: string[], options: RunOptions): Promise<RgScan> {
  const maxLines = options.maxLines ?? 3000;
  const maxBytes = options.maxBytes ?? 1_200_000;
  if (options.forceFallback)
    return Promise.resolve({ matches: [], truncated: false, unavailable: true });
  return new Promise((resolveScan) => {
    let settled = false;
    const finish = (scan: RgScan) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      options.signal?.removeEventListener("abort", onAbort);
      resolveScan(scan);
    };
    let child;
    try {
      child = spawn(resolveRipgrep(options.rgPath), args, {
        cwd: root,
        windowsHide: true,
        stdio: ["ignore", "pipe", "pipe"],
        env: { ...process.env, RIPGREP_CONFIG_PATH: "" },
      });
    } catch {
      finish({ matches: [], truncated: false, unavailable: true });
      return;
    }
    const matches: RgMatch[] = [];
    let truncated = false;
    let buffer = "";
    let bytes = 0;
    let stderr = "";
    const kill = () => {
      truncated = true;
      try {
        child.kill();
      } catch {
        // already gone
      }
    };
    const onAbort = () => kill();
    options.signal?.addEventListener("abort", onAbort, { once: true });
    const timer = setTimeout(() => kill(), options.timeoutMs ?? 4000);
    const parseLine = (line: string) => {
      if (line.length === 0) return;
      if (matches.length >= maxLines) {
        kill();
        return;
      }
      const parsed = /^(.*?):(\d+):(\d+):(.*)$/.exec(line);
      if (!parsed) return;
      const path = (parsed[1] ?? "").replaceAll("\\", "/");
      if (!codeFileAllowed(path)) return;
      matches.push({
        path,
        line: Number(parsed[2]),
        column: Number(parsed[3]),
        text: parsed[4] ?? "",
      });
    };
    child.stdout?.setEncoding("utf8");
    child.stdout?.on("data", (chunk: string) => {
      bytes += Buffer.byteLength(chunk);
      buffer += chunk;
      let newline = buffer.indexOf("\n");
      while (newline >= 0) {
        parseLine(buffer.slice(0, newline).replace(/\r$/, ""));
        buffer = buffer.slice(newline + 1);
        if (truncated) break;
        newline = buffer.indexOf("\n");
      }
      if (bytes > maxBytes) kill();
    });
    child.stderr?.setEncoding("utf8");
    child.stderr?.on("data", (chunk: string) => {
      if (stderr.length < 1000) stderr += chunk;
    });
    child.on("error", (error: NodeJS.ErrnoException) => {
      finish({
        matches,
        truncated,
        ...(error.code === "ENOENT" ? { unavailable: true } : {}),
      });
    });
    child.on("close", () => {
      if (buffer.trim()) parseLine(buffer.replace(/\r$/, ""));
      finish({ matches, truncated });
    });
  });
}

function rgMatchArgs(extra: readonly string[] = []): string[] {
  return [
    "--no-config",
    "--no-heading",
    "--with-filename",
    "--line-number",
    "--column",
    "--color",
    "never",
    "--hidden",
    "--no-require-git",
    ...SKIP_GLOBS,
    ...EXTRA_GLOBS,
    ...extra,
  ];
}

/* ----------------------------- fallback scanning ----------------------------- */

const FALLBACK_READ_CONCURRENCY = 8;

/** Bounded-concurrency map: keeps fallback file I/O overlapping without unbounded memory. */
async function fallbackParallelMap<T>(
  items: readonly string[],
  worker: (item: string) => Promise<T>,
): Promise<T[]> {
  const results = new Array<T>(items.length);
  let next = 0;
  const runners = Array.from(
    { length: Math.min(FALLBACK_READ_CONCURRENCY, items.length) },
    async () => {
      for (;;) {
        const index = next;
        next += 1;
        if (index >= items.length) return;
        results[index] = await worker(items[index] as string);
      }
    },
  );
  await Promise.all(runners);
  return results;
}

async function fallbackSymbolScan(
  root: string,
  symbol: string,
  scope: string,
  options: RunOptions,
): Promise<RgScan> {
  const deadline = Date.now() + (options.timeoutMs ?? 4000);
  const listing = await listSearchableProjectFiles(root, options.signal);
  const paths = listing.paths
    .filter((path) => scope === "." || path === scope || path.startsWith(`${scope}/`))
    .slice(0, 2000);
  const wordLike = /^[A-Za-z_$][\w$]*$/.test(symbol);
  const pattern = new RegExp(
    wordLike ? `(?<![A-Za-z0-9_$])${escapeRegExp(symbol)}(?![A-Za-z0-9_$])` : escapeRegExp(symbol),
    "g",
  );
  const perPath = await fallbackParallelMap(paths, async (path) => {
    if (Date.now() > deadline) return { hits: [] as RgMatch[], cutoff: true };
    options.signal?.throwIfAborted();
    try {
      const text = await readPrefix(join(root, path), 512 * 1024);
      const lines = text.split(/\r?\n/);
      const hits: RgMatch[] = [];
      for (let index = 0; index < lines.length; index += 1) {
        const line = lines[index] ?? "";
        pattern.lastIndex = 0;
        const found = pattern.exec(line);
        if (found) hits.push({ path, line: index + 1, column: found.index + 1, text: line });
      }
      return { hits, cutoff: false };
    } catch {
      return { hits: [] as RgMatch[], cutoff: false };
    }
  });
  const matches: RgMatch[] = [];
  let truncated = listing.truncated;
  for (const item of perPath) {
    if (item.cutoff) {
      truncated = true;
      break;
    }
    for (const match of item.hits) {
      if (matches.length >= 2500) {
        truncated = true;
        break;
      }
      matches.push(match);
    }
    if (matches.length >= 2500) break;
  }
  return { matches, truncated };
}

async function fallbackDeclarationScan(
  root: string,
  scope: string,
  options: RunOptions,
): Promise<RgScan> {
  const deadline = Date.now() + (options.timeoutMs ?? 4000);
  const listing = await listSearchableProjectFiles(root, options.signal);
  const paths = listing.paths
    .filter((path) => scope === "." || path === scope || path.startsWith(`${scope}/`))
    .filter((path) => searchableProjectFile(path))
    .slice(0, 1500);
  const perPath = await fallbackParallelMap(paths, async (path) => {
    if (Date.now() > deadline) return { hits: [] as RgMatch[], cutoff: true };
    options.signal?.throwIfAborted();
    try {
      const text = await readPrefix(join(root, path), 384 * 1024);
      const lines = text.split(/\r?\n/);
      const hits: RgMatch[] = [];
      for (let index = 0; index < lines.length; index += 1) {
        const line = lines[index] ?? "";
        const declaration = declarationAtLine(line, index + 1);
        if (declaration)
          hits.push({ path, line: index + 1, column: declaration.column, text: line });
      }
      return { hits, cutoff: false };
    } catch {
      return { hits: [] as RgMatch[], cutoff: false };
    }
  });
  const matches: RgMatch[] = [];
  let truncated = listing.truncated;
  for (const item of perPath) {
    if (item.cutoff) {
      truncated = true;
      break;
    }
    for (const match of item.hits) {
      if (matches.length >= 2500) {
        truncated = true;
        break;
      }
      matches.push(match);
    }
    if (matches.length >= 2500) break;
  }
  return { matches, truncated };
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

async function readPrefix(path: string, maxBytes: number): Promise<string> {
  const file = await open(path, "r");
  try {
    const info = await file.stat();
    const length = Math.min(Math.max(info.size, 0), maxBytes);
    if (length === 0) return "";
    const buffer = Buffer.allocUnsafe(length);
    const { bytesRead } = await file.read(buffer, 0, length, 0);
    return buffer.subarray(0, bytesRead).toString("utf8");
  } finally {
    await file.close();
  }
}

/* ------------------------------- path handling ------------------------------- */

async function resolveInsideRoot(
  root: string,
  input: string,
): Promise<{ absolute: string; relative: string; directory: boolean }> {
  if (typeof input !== "string" || !input.trim() || input.includes("\0") || /[\r\n]/.test(input))
    throw new Error("path must be a non-empty workspace-relative path.");
  if (isAbsolute(input) || /^[a-zA-Z]:/.test(input) || input.startsWith("\\\\"))
    throw new Error("path must be workspace-relative.");
  const normalized = input.replaceAll("\\", "/");
  if (normalized.split("/").some((part) => part === ".."))
    throw new Error("path must stay inside the workspace.");
  const candidate = resolve(root, normalized);
  let real: string;
  let info;
  try {
    real = await realpath(candidate);
    info = await stat(real);
  } catch {
    throw new Error(`Path not found: ${normalized}`);
  }
  const rel = relative(root, real).replaceAll("\\", "/");
  if (rel === ".." || rel.startsWith("../") || isAbsolute(rel))
    throw new Error("path must stay inside the workspace.");
  return { absolute: real, relative: rel || ".", directory: info.isDirectory() };
}

async function rootPath(cwd: string): Promise<string> {
  try {
    return await realpath(cwd);
  } catch {
    return resolve(cwd);
  }
}

const DECL_SCAN_KEYWORD_PATTERN = `^[ \\t]*(?:(?:export|pub(?:\\([^)]*\\))?|public|private|protected|internal|static|final|abstract|readonly|async|synchronized|override|virtual|extern|inline|constexpr|friend|declare|default|unsafe|data|sealed|open|inner|partial)\\s+)*(?:class|interface|struct|enum|trait|protocol|record|union|type|typedef|namespace|module|object|impl|def|fn|func|function|fun|sub|proc|macro_rules|macro|const|let|var|val|static)\\s+[A-Za-z_$]`;
const DECL_SCAN_GO_METHOD_PATTERN = `^[ \\t]*func\\s+\\([^)]*\\)\\s+[A-Za-z_$][\\w$]*\\s*\\(`;

/* --------------------------------- actions ---------------------------------- */

interface DeclarationHit {
  readonly path: string;
  readonly declaration: CodeDeclaration;
}

function declarationMatches(matches: readonly RgMatch[]): DeclarationHit[] {
  const seen = new Set<string>();
  const hits: DeclarationHit[] = [];
  for (const match of matches) {
    for (const declaration of extractDeclarations(match.text, 1)) {
      const key = `${match.path}|${declaration.line}|${declaration.name}`;
      if (seen.has(key)) continue;
      seen.add(key);
      hits.push({ path: match.path, declaration: { ...declaration, line: match.line } });
    }
  }
  return hits;
}

async function scanDeclarations(
  root: string,
  scope: string,
  options: ActionOptions,
): Promise<{ hits: DeclarationHit[]; truncated: boolean }> {
  const scan = await runRipgrep(
    root,
    [
      ...rgMatchArgs(["-m", "80"]),
      "-e",
      DECL_SCAN_KEYWORD_PATTERN,
      "-e",
      DECL_SCAN_GO_METHOD_PATTERN,
      ...(scope === "." ? [] : [scope]),
    ],
    {
      rgPath: options.rgPath,
      forceFallback: options.forceFallback,
      signal: options.signal,
      timeoutMs: options.timeoutMs,
      maxLines: 4000,
    },
  );
  if (scan.unavailable) {
    const fallback = await fallbackDeclarationScan(root, scope, options);
    return { hits: declarationMatches(fallback.matches), truncated: fallback.truncated };
  }
  return { hits: declarationMatches(scan.matches), truncated: scan.truncated };
}

function depthScore(path: string): number {
  return Math.max(0, 3 - (path.split("/").length - 1) * 0.5);
}

function trimToBudget<T extends object>(
  value: T,
  budgetTokens: number,
  shrink: (current: T) => T | undefined,
): T {
  const maxChars = Math.max(256, budgetTokens * 4);
  let current = value;
  let guard = 0;
  while (JSON.stringify(current).length > maxChars && guard < 500) {
    const next = shrink(current);
    if (next === undefined) break;
    current = next;
    guard += 1;
  }
  return current;
}

async function actionMap(
  root: string,
  input: CodeToolInput,
  options: ActionOptions,
): Promise<Record<string, unknown>> {
  const limit = clampInt(input.limit, 12, 1, 40);
  const budget = clampInt(input.budget_tokens, 512, 64, 2048);
  const scope = input.path ? await resolveInsideRoot(root, input.path) : undefined;
  if (scope && !scope.directory) throw new Error("path must be a directory for map.");
  const scopeRel = scope?.relative ?? ".";
  const ttl = options.cacheTtlMs ?? DEFAULT_TTL_MS;
  const key = `map|${root}|${scopeRel}|${limit}|${budget}`;
  const cached = cacheGet<Record<string, unknown>>(key, ttl);
  if (cached) return cached;
  const { hits, truncated } = await scanDeclarations(root, scopeRel, options);
  interface FileGroup {
    path: string;
    score: number;
    decls: [number, CodeSymbolKind, string][];
  }
  const files = new Map<string, FileGroup>();
  for (const hit of hits) {
    const group = files.get(hit.path) ?? { path: hit.path, score: 0, decls: [] };
    if (
      group.decls.length < 25 &&
      !group.decls.some((entry) => entry[0] === hit.declaration.line)
    ) {
      group.decls.push([hit.declaration.line, hit.declaration.kind, hit.declaration.name]);
      group.score += KIND_WEIGHT[hit.declaration.kind] + depthScore(hit.path);
    }
    files.set(hit.path, group);
  }
  const ranked = [...files.values()].sort(
    (left, right) => right.score - left.score || left.path.localeCompare(right.path),
  );
  const chosen = ranked.slice(0, limit).map((group) => ({
    path: group.path,
    decls: group.decls.sort((left, right) => left[0] - right[0]),
  }));
  const result = {
    files: chosen,
    shownFiles: chosen.length,
    totalFiles: files.size,
    totalDecls: hits.length,
    ...(truncated ? { partial: true } : {}),
  };
  type MapFile = { path: string; decls: [number, CodeSymbolKind, string][] };
  const trimmed = trimToBudget<typeof result | Record<string, unknown>>(
    result,
    budget,
    (current) => {
      const files = [...(current.files as MapFile[])];
      if (files.length === 0) return undefined;
      const last = files[files.length - 1];
      if (last && last.decls.length > 2) {
        files[files.length - 1] = {
          ...last,
          decls: last.decls.slice(0, Math.max(1, Math.floor(last.decls.length / 2))),
        };
      } else {
        files.pop();
      }
      return { ...current, files, truncated: true };
    },
  );
  const withFlag =
    (trimmed.files as unknown[]).length < chosen.length ? { ...trimmed, truncated: true } : trimmed;
  cacheSet(key, withFlag, ttl);
  return withFlag;
}

async function actionOutline(
  root: string,
  input: CodeToolInput,
  options: ActionOptions,
): Promise<Record<string, unknown>> {
  const limit = clampInt(input.limit, 60, 1, 60);
  const budget = clampInt(input.budget_tokens, 512, 64, 2048);
  if (typeof input.path !== "string" || !input.path.trim())
    throw new Error("path (workspace-relative file) is required for outline.");
  const target = await resolveInsideRoot(root, input.path);
  if (target.directory) throw new Error("path must be a file for outline.");
  if (!codeFileAllowed(target.relative))
    throw new Error("path is not a searchable text source file.");
  const ttl = options.cacheTtlMs ?? DEFAULT_TTL_MS;
  const info = await stat(target.absolute);
  const key = `outline|${root}|${target.relative}|${info.mtimeMs}|${info.size}|${limit}|${budget}`;
  const cached = cacheGet<Record<string, unknown>>(key, ttl);
  if (cached) return cached;
  const text = await readPrefix(target.absolute, 512 * 1024);
  const declarations = extractDeclarations(text);
  const symbols = declarations
    .slice(0, limit)
    .map(
      (entry) =>
        [entry.line, entry.kind, entry.name, entry.signature] as [
          number,
          CodeSymbolKind,
          string,
          string,
        ],
    );
  const result = {
    path: target.relative,
    symbols,
    count: declarations.length,
    ...(declarations.length > symbols.length ? { truncated: true } : {}),
  };
  const trimmed = trimToBudget<Record<string, unknown>>({ ...result }, budget, (current) => {
    const symbols = current.symbols as unknown[];
    if (symbols.length === 0) return undefined;
    return { ...current, symbols: symbols.slice(0, -1), truncated: true };
  });
  cacheSet(key, trimmed, ttl);
  return trimmed;
}

async function scanSymbol(
  root: string,
  symbol: string,
  scopeRel: string,
  options: ActionOptions,
): Promise<RgScan> {
  const wordLike = /^[A-Za-z_$][\w$]*$/.test(symbol);
  const args = [
    ...rgMatchArgs(["-m", "25"]),
    ...(wordLike ? ["-w"] : []),
    "-F",
    "-e",
    symbol,
    ...(scopeRel === "." ? [] : [scopeRel]),
  ];
  const scan = await runRipgrep(root, args, {
    rgPath: options.rgPath,
    forceFallback: options.forceFallback,
    signal: options.signal,
    timeoutMs: options.timeoutMs,
    maxLines: 4000,
  });
  if (scan.unavailable)
    return fallbackSymbolScan(root, symbol, scopeRel, {
      signal: options.signal,
      timeoutMs: options.timeoutMs,
    });
  return scan;
}

async function scanSymbolCached(
  root: string,
  symbol: string,
  scopeRel: string,
  options: ActionOptions,
): Promise<RgScan> {
  const ttl = options.cacheTtlMs ?? DEFAULT_TTL_MS;
  const key = `scan|${root}|${scopeRel}|${symbol}`;
  const cached = scanCacheGet(key, ttl);
  if (cached) return cached;
  const scan = await scanSymbol(root, symbol, scopeRel, options);
  scanCacheSet(key, scan, ttl);
  return scan;
}

function classifyHit(match: RgMatch, symbol: string): string | undefined {
  if (matchesDeclaration(match.text, symbol)) return "decl";
  if (new RegExp(`${escapeRegExp(symbol)}\\s*\\(`).test(match.text)) return "call";
  return undefined;
}

function matchesDeclaration(line: string, symbol: string): CodeDeclaration | undefined {
  return extractDeclarations(line, 1).find((entry) => entry.name === symbol);
}

async function actionDef(
  root: string,
  input: CodeToolInput,
  options: ActionOptions,
): Promise<Record<string, unknown>> {
  const symbol = validateSymbol(input.symbol);
  const limit = clampInt(input.limit, 8, 1, 20);
  const budget = clampInt(input.budget_tokens, 512, 64, 2048);
  const snippet = input.snippet === true;
  const scope = input.path ? await resolveInsideRoot(root, input.path) : undefined;
  if (scope && !scope.directory) throw new Error("path must be a directory for def.");
  const scopeRel = scope?.relative ?? ".";
  const ttl = options.cacheTtlMs ?? DEFAULT_TTL_MS;
  const key = `def|${root}|${scopeRel}|${symbol}|${limit}|${budget}|${snippet}`;
  const cached = cacheGet<Record<string, unknown>>(key, ttl);
  if (cached) return cached;
  const scan = await scanSymbolCached(root, symbol, scopeRel, options);
  interface Candidate {
    path: string;
    line: number;
    column: number;
    kind: CodeSymbolKind | "occurrence";
    signature: string;
    score: number;
  }
  const seen = new Set<string>();
  const candidates: Candidate[] = [];
  const lowerSymbol = symbol.toLowerCase();
  for (const match of scan.matches) {
    const declaration = matchesDeclaration(match.text, symbol);
    const keyHit = `${match.path}|${match.line}`;
    if (seen.has(keyHit)) continue;
    const stem = basename(match.path).toLowerCase();
    const nameBonus = stem.includes(lowerSymbol) ? 6 : 0;
    const score =
      (declaration ? KIND_WEIGHT[declaration.kind] * 2 + 8 : 0) +
      nameBonus +
      depthScore(match.path);
    if (!declaration && candidates.some((entry) => entry.kind !== "occurrence")) continue;
    seen.add(keyHit);
    candidates.push({
      path: match.path,
      line: match.line,
      column: match.column,
      kind: declaration?.kind ?? "occurrence",
      signature: declaration?.signature ?? collapse(match.text.trim()).slice(0, 120),
      score,
    });
  }
  candidates.sort((left, right) => right.score - left.score || left.path.localeCompare(right.path));
  const declarations = candidates
    .filter((entry) => entry.kind !== "occurrence")
    .slice(0, limit)
    .map((entry) => ({
      path: entry.path,
      line: entry.line,
      column: entry.column,
      kind: entry.kind,
      ...(snippet || entry.kind !== "occurrence"
        ? { sig: entry.signature.slice(0, snippet ? 120 : 90) }
        : {}),
    }));
  const result = {
    symbol,
    declarations,
    ...(declarations.length === 0 && candidates[0]
      ? {
          fallback: [
            {
              path: candidates[0].path,
              line: candidates[0].line,
              column: candidates[0].column,
              ...(snippet ? { sig: candidates[0].signature } : {}),
            },
          ],
        }
      : {}),
    matches: scan.matches.length,
    ...(scan.truncated ? { partial: true } : {}),
  };
  const trimmed = trimToBudget<Record<string, unknown>>({ ...result }, budget, (current) => {
    const declarations = current.declarations as unknown[];
    if (declarations.length > 1)
      return { ...current, declarations: declarations.slice(0, -1), truncated: true };
    if (declarations.length === 1) return { ...current, declarations: [], truncated: true };
    return undefined;
  });
  cacheSet(key, trimmed, ttl);
  return trimmed;
}

async function actionRefs(
  root: string,
  input: CodeToolInput,
  options: ActionOptions,
): Promise<Record<string, unknown>> {
  const symbol = validateSymbol(input.symbol);
  const limit = clampInt(input.limit, 10, 1, 30);
  const budget = clampInt(input.budget_tokens, 512, 64, 2048);
  const snippet = input.snippet === true;
  const scope = input.path ? await resolveInsideRoot(root, input.path) : undefined;
  if (scope && !scope.directory) throw new Error("path must be a directory for refs.");
  const scopeRel = scope?.relative ?? ".";
  const ttl = options.cacheTtlMs ?? DEFAULT_TTL_MS;
  const key = `refs|${root}|${scopeRel}|${symbol}|${limit}|${budget}|${snippet}`;
  const cached = cacheGet<Record<string, unknown>>(key, ttl);
  if (cached) return cached;
  const scan = await scanSymbolCached(root, symbol, scopeRel, options);
  interface Group {
    path: string;
    count: number;
    hasDecl: boolean;
    hits: [number, number, string, ...string[]][];
  }
  const groups = new Map<string, Group>();
  for (const match of scan.matches) {
    const group = groups.get(match.path) ?? {
      path: match.path,
      count: 0,
      hasDecl: false,
      hits: [],
    };
    group.count += 1;
    const tag = classifyHit(match, symbol) ?? "use";
    if (tag === "decl") group.hasDecl = true;
    if (group.hits.length < 6) {
      const entry: [number, number, string, ...string[]] = [match.line, match.column, tag];
      if (snippet) entry.push(collapse(match.text.trim()).slice(0, 96));
      group.hits.push(entry);
    }
    groups.set(match.path, group);
  }
  const ranked = [...groups.values()].sort(
    (left, right) =>
      Number(right.hasDecl) - Number(left.hasDecl) ||
      right.count - left.count ||
      left.path.localeCompare(right.path),
  );
  const files = ranked.slice(0, limit).map((group) => ({
    path: group.path,
    count: group.count,
    hits: group.hits,
    ...(group.count > group.hits.length ? { more: group.count - group.hits.length } : {}),
  }));
  const result = {
    symbol,
    total: scan.matches.length,
    filesTotal: groups.size,
    files,
    ...(scan.truncated ? { partial: true } : {}),
  };
  const trimmed = trimToBudget<Record<string, unknown>>({ ...result }, budget, (current) => {
    const filesList = current.files as unknown[];
    if (filesList.length === 0) return undefined;
    return { ...current, files: filesList.slice(0, -1), truncated: true };
  });
  const withFlag =
    (trimmed.files as unknown[]).length < files.length ? { ...trimmed, truncated: true } : trimmed;
  cacheSet(key, withFlag, ttl);
  return withFlag;
}

interface CountEntry {
  readonly path: string;
  readonly count: number;
}

interface CountScan {
  readonly entries: CountEntry[];
}
function runRipgrepCount(root: string, args: string[], options: RunOptions): Promise<CountScan> {
  if (options.forceFallback) return Promise.resolve({ entries: [] });
  return new Promise((resolveScan) => {
    let settled = false;
    const finish = (entries: CountEntry[]) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      options.signal?.removeEventListener("abort", onAbort);
      resolveScan({ entries });
    };
    let child;
    try {
      child = spawn(resolveRipgrep(options.rgPath), args, {
        cwd: root,
        windowsHide: true,
        stdio: ["ignore", "pipe", "pipe"],
        env: { ...process.env, RIPGREP_CONFIG_PATH: "" },
      });
    } catch {
      finish([]);
      return;
    }
    const entries: CountEntry[] = [];
    let buffer = "";
    let bytes = 0;
    const kill = () => {
      try {
        child.kill();
      } catch {
        // gone
      }
    };
    const onAbort = () => kill();
    options.signal?.addEventListener("abort", onAbort, { once: true });
    const timer = setTimeout(() => kill(), options.timeoutMs ?? 3000);
    const parseLine = (line: string) => {
      const parsed = /^(.*?):(\d+)$/.exec(line);
      if (!parsed) return;
      entries.push({
        path: (parsed[1] ?? "").replaceAll("\\", "/"),
        count: Number(parsed[2]),
      });
    };
    child.stdout?.setEncoding("utf8");
    child.stdout?.on("data", (chunk: string) => {
      bytes += Buffer.byteLength(chunk);
      buffer += chunk;
      if (bytes > 300_000) kill();
      let newline = buffer.indexOf("\n");
      while (newline >= 0) {
        parseLine(buffer.slice(0, newline).replace(/\r$/, ""));
        buffer = buffer.slice(newline + 1);
        newline = buffer.indexOf("\n");
      }
    });
    child.on("error", () => finish(entries));
    child.on("close", () => {
      if (buffer.trim()) parseLine(buffer.replace(/\r$/, ""));
      finish(entries);
    });
  });
}

async function countLineMatches(
  root: string,
  pattern: string,
  options: ActionOptions,
): Promise<CountEntry[]> {
  if (options.forceFallback) {
    return fallbackCountMatches(root, pattern, options);
  }
  const scan = await runRipgrepCount(
    root,
    [
      "--no-config",
      "--with-filename",
      "--count-matches",
      "--color",
      "never",
      "--hidden",
      "--no-require-git",
      ...SKIP_GLOBS,
      ...EXTRA_GLOBS,
      "-e",
      pattern,
    ],
    {
      rgPath: options.rgPath,
      signal: options.signal,
      timeoutMs: options.timeoutMs,
      maxLines: 600,
    },
  );
  return scan.entries.filter((entry) => codeFileAllowed(entry.path));
}

async function fallbackCountMatches(
  root: string,
  pattern: string,
  options: ActionOptions,
): Promise<CountEntry[]> {
  try {
    new RegExp(pattern);
  } catch {
    return [];
  }
  const listing = await listSearchableProjectFiles(root, options.signal);
  const perPath = await fallbackParallelMap(listing.paths.slice(0, 800), async (path) => {
    options.signal?.throwIfAborted();
    try {
      const text = await readPrefix(join(root, path), 128 * 1024);
      const matches = text.match(new RegExp(pattern, "g"));
      return matches && matches.length > 0 && codeFileAllowed(path)
        ? { path, count: matches.length }
        : undefined;
    } catch {
      return undefined;
    }
  });
  return perPath.filter((entry): entry is CountEntry => entry !== undefined);
}

/** Walks up from the workspace root; avoids spawning git in plain temp folders. */
function hasGitMetadata(root: string): boolean {
  let directory = root;
  for (let depth = 0; depth < 10; depth += 1) {
    if (existsSync(join(directory, ".git"))) return true;
    const parent = dirname(directory);
    if (parent === directory) break;
    directory = parent;
  }
  return false;
}

function gitLogCacheGet(key: string, ttlMs: number): CountEntry[] | undefined {
  if (ttlMs <= 0) return undefined;
  const entry = gitLogCache.get(key);
  if (!entry) {
    gitLogCacheMisses += 1;
    return undefined;
  }
  if (entry.expiresAt <= Date.now()) {
    gitLogCache.delete(key);
    gitLogCacheBytes -= entry.bytes;
    gitLogCacheMisses += 1;
    return undefined;
  }
  gitLogCacheHits += 1;
  return entry.value as CountEntry[];
}

function gitLogCacheSet(key: string, entries: CountEntry[], ttlMs: number): void {
  if (ttlMs <= 0) return;
  const bytes = JSON.stringify(entries).length;
  if (bytes > MAX_GIT_LOG_BYTES / 3) return;
  const previous = gitLogCache.get(key);
  if (previous) {
    gitLogCache.delete(key);
    gitLogCacheBytes -= previous.bytes;
  }
  gitLogCache.set(key, { value: entries, bytes, expiresAt: Date.now() + ttlMs });
  gitLogCacheBytes += bytes;
  while (gitLogCache.size > MAX_GIT_LOG_ENTRIES || gitLogCacheBytes > MAX_GIT_LOG_BYTES) {
    const oldest = gitLogCache.keys().next().value as string | undefined;
    if (oldest === undefined) break;
    const entry = gitLogCache.get(oldest);
    gitLogCache.delete(oldest);
    if (entry) gitLogCacheBytes -= entry.bytes;
  }
}

async function coChangedFiles(
  root: string,
  path: string,
  options: ActionOptions,
): Promise<CountEntry[]> {
  const ttl = options.cacheTtlMs ?? DEFAULT_TTL_MS;
  const cacheKey = `git|${root}|${path}`;
  const cached = gitLogCacheGet(cacheKey, ttl);
  if (cached) return cached;
  if (!hasGitMetadata(root)) return [];
  return new Promise((resolveEntries) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let cacheable = true;
    let child: ReturnType<typeof spawn> | undefined;
    const onAbort = () => {
      cacheable = false;
      try {
        child?.kill();
      } catch {
        // gone
      }
    };
    const finish = (entries: CountEntry[], store: boolean) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      options.signal?.removeEventListener("abort", onAbort);
      if (store) gitLogCacheSet(cacheKey, entries, ttl);
      resolveEntries(entries);
    };
    try {
      child = spawn(
        "git",
        ["-C", root, "log", "--full-diff", "--format=", "--name-only", "-n", "200", "--", path],
        { windowsHide: true, stdio: ["ignore", "pipe", "ignore"] },
      );
    } catch {
      finish([], false);
      return;
    }
    const counts = new Map<string, number>();
    let buffer = "";
    options.signal?.addEventListener("abort", onAbort, { once: true });
    timer = setTimeout(onAbort, 2000);
    child.stdout?.setEncoding("utf8");
    child.stdout?.on("data", (chunk: string) => {
      buffer += chunk;
      if (buffer.length > 400_000) {
        onAbort();
        return;
      }
      let newline = buffer.indexOf("\n");
      while (newline >= 0) {
        const line = buffer.slice(0, newline).replace(/\r$/, "").trim();
        buffer = buffer.slice(newline + 1);
        if (line) {
          const normalized = line.replaceAll("\\", "/");
          if (normalized !== path && codeFileAllowed(normalized))
            counts.set(normalized, (counts.get(normalized) ?? 0) + 1);
        }
        newline = buffer.indexOf("\n");
      }
    });
    child.on("error", () => finish([], false));
    child.on("close", () => {
      const entries = [...counts.entries()]
        .map(([file, count]) => ({ path: file, count }))
        .sort((left, right) => right.count - left.count)
        .slice(0, 20);
      finish(entries, cacheable);
    });
  });
}

async function actionRelated(
  root: string,
  input: CodeToolInput,
  options: ActionOptions,
): Promise<Record<string, unknown>> {
  const limit = clampInt(input.limit, 10, 1, 20);
  const budget = clampInt(input.budget_tokens, 512, 64, 2048);
  const ttl = options.cacheTtlMs ?? DEFAULT_TTL_MS;
  const symbolInput =
    typeof input.symbol === "string" && input.symbol.trim() ? input.symbol.trim() : "";
  if (symbolInput.length > 0) {
    const symbol = validateSymbol(symbolInput);
    const key = `related|symbol|${root}|${symbol}|${limit}|${budget}`;
    const cached = cacheGet<Record<string, unknown>>(key, ttl);
    if (cached) return cached;
    const refs = await actionRefs(
      root,
      {
        action: "refs",
        symbol,
        limit,
        budget_tokens: 2048,
        ...(input.path ? { path: input.path } : {}),
      },
      options,
    );
    const files = (refs.files as { path: string; count: number; hits: unknown[] }[]) ?? [];
    const related = files.slice(0, limit).map((file) => ({
      path: file.path,
      score: file.count,
      why: file.hits.some((hit) => Array.isArray(hit) && hit[2] === "decl")
        ? ["declaration", `refs:${file.count}`]
        : [`refs:${file.count}`],
    }));
    const result = { target: symbol, related, total: related.length };
    const trimmed = trimToBudget<Record<string, unknown>>({ ...result }, budget, (current) => {
      const relatedList = current.related as unknown[];
      if (relatedList.length === 0) return undefined;
      return { ...current, related: relatedList.slice(0, -1), truncated: true };
    });
    cacheSet(key, trimmed, ttl);
    return trimmed;
  }
  if (typeof input.path !== "string" || !input.path.trim())
    throw new Error("related needs symbol or path.");
  const target = await resolveInsideRoot(root, input.path);
  if (target.directory) throw new Error("path must be a file for related.");
  const key = `related|path|${root}|${target.relative}|${limit}|${budget}`;
  const cached = cacheGet<Record<string, unknown>>(key, ttl);
  if (cached) return cached;
  const text = await readPrefix(target.absolute, 200 * 1024);
  const identifiers = distinctiveIdentifiers(text, 8);
  const scores = new Map<string, { score: number; why: string[] }>();
  const bump = (path: string, amount: number, reason: string) => {
    if (path === target.relative) return;
    const entry = scores.get(path) ?? { score: 0, why: [] };
    entry.score += amount;
    if (!entry.why.includes(reason)) entry.why.push(reason);
    scores.set(path, entry);
  };
  const stem = basename(target.relative).replace(/\.[^.]+$/, "");
  const [shared, mentions, cochange] = await Promise.all([
    identifiers.length > 0
      ? countLineMatches(root, `\\b(?:${identifiers.map(escapeRegExp).join("|")})\\b`, options)
      : Promise.resolve([] as CountEntry[]),
    stem.length >= 3
      ? countLineMatches(root, `\\b${escapeRegExp(stem)}\\b`, options)
      : Promise.resolve([] as CountEntry[]),
    coChangedFiles(root, target.relative, options),
  ]);
  for (const entry of shared) bump(entry.path, Math.min(entry.count, 15) * 1.5, "shared-ids");
  for (const entry of mentions) bump(entry.path, Math.min(entry.count, 10) * 2, "mentions");
  for (const entry of cochange) bump(entry.path, entry.count * 1.5, `cochange:${entry.count}`);
  try {
    const siblings = await readdir(dirname(target.absolute), { withFileTypes: true });
    const dir =
      dirname(target.relative) === "." ? "" : `${dirname(target.relative).replaceAll("\\", "/")}/`;
    for (const sibling of siblings.slice(0, 40)) {
      if (!sibling.isFile() || sibling.name === basename(target.relative)) continue;
      const rel = `${dir}${sibling.name}`;
      if (codeFileAllowed(rel)) bump(rel, 1, "same-dir");
    }
  } catch {
    // directory unreadable: skip siblings
  }
  const related = [...scores.entries()]
    .map(([path, entry]) => ({
      path,
      score: Math.round(entry.score * 10) / 10,
      why: entry.why,
    }))
    .sort((left, right) => right.score - left.score || left.path.localeCompare(right.path))
    .slice(0, limit);
  const result = {
    target: target.relative,
    identifiers,
    related,
    total: related.length,
  };
  const trimmed = trimToBudget<Record<string, unknown>>({ ...result }, budget, (current) => {
    const relatedList = current.related as unknown[];
    if (relatedList.length === 0) return undefined;
    return { ...current, related: relatedList.slice(0, -1), truncated: true };
  });
  cacheSet(key, trimmed, ttl);
  return trimmed;
}

function validateSymbol(value: unknown): string {
  if (typeof value !== "string") throw new Error("symbol is required for this action.");
  const symbol = value.trim();
  if (!symbol || symbol.length > 120 || /[\r\n\0]/.test(symbol))
    throw new Error("symbol must be 1-120 characters on one line.");
  return symbol;
}

function clampInt(value: unknown, fallback: number, min: number, max: number): number {
  if (typeof value !== "number" || !Number.isInteger(value)) return fallback;
  return Math.min(max, Math.max(min, value));
}

const ACTIONS = ["map", "outline", "def", "refs", "related", "run"] as const;
const STEP_ACTIONS = ["map", "outline", "def", "refs", "related"] as const;

/** Executes one `code` tool call against a workspace root. */
export async function runCodeTool(
  cwd: string,
  input: CodeToolInput,
  options: ProjectCodeOptions = {},
  signal?: AbortSignal,
): Promise<Record<string, unknown>> {
  const root = await rootPath(cwd);
  const action = typeof input.action === "string" ? input.action : "";
  const context = { ...options, signal };
  if (action === "run") {
    const steps = Array.isArray(input.steps) ? input.steps : [];
    if (steps.length === 0) throw new Error("steps must be a non-empty array for run.");
    if (steps.length > 8) throw new Error("run accepts at most 8 steps.");
    const totalBudget = clampInt(input.budget_tokens, 512, 64, 2048);
    const stepBudget = Math.max(64, Math.floor(totalBudget / steps.length));
    const started = Date.now();
    const results: Record<string, unknown>[] = [];
    let failedAt: number | undefined;
    for (const [index, raw] of steps.entries()) {
      const step = raw as CodeToolInput;
      if (!step || typeof step !== "object" || String(step.action) === "run")
        throw new Error("Each run step must be an object with a single non-run action.");
      if (!STEP_ACTIONS.includes(step.action as (typeof STEP_ACTIONS)[number]))
        throw new Error(`Unknown code action: ${String(step.action)}`);
      try {
        const result = await runCodeTool(
          cwd,
          {
            ...step,
            budget_tokens: clampInt(step.budget_tokens, stepBudget, 64, 2048),
          },
          options,
          signal,
        );
        results.push(result);
      } catch (error) {
        results.push({ action: step.action, error: errorMessage(error) });
        failedAt = index;
        break;
      }
    }
    return {
      ok: failedAt === undefined,
      ms: Date.now() - started,
      ...(failedAt === undefined ? {} : { failedAt }),
      results,
    };
  }
  if (!ACTIONS.includes(action as (typeof ACTIONS)[number]))
    throw new Error(`Unknown code action: ${action || "(empty)"}`);
  switch (action) {
    case "map":
      return actionMap(root, input, context);
    case "outline":
      return actionOutline(root, input, context);
    case "def":
      return actionDef(root, input, context);
    case "refs":
      return actionRefs(root, input, context);
    case "related":
      return actionRelated(root, input, context);
    default:
      throw new Error(`Unknown code action: ${action}`);
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Deferred agent tool over runCodeTool: one call returns compact locations, never file bodies. */
export function projectCodeExtension(
  cwd: string,
  options: ProjectCodeOptions = {},
): ExtensionFactory {
  return (pi) => {
    const properties = {
      action: { type: "string", enum: [...ACTIONS] },
      symbol: { type: "string", maxLength: 120 },
      path: { type: "string", maxLength: 512 },
      limit: { type: "integer", minimum: 1, maximum: 60 },
      budget_tokens: { type: "integer", minimum: 64, maximum: 2048 },
      snippet: { type: "boolean" },
    } as const;
    pi.registerTool({
      name: "code",
      label: "Code map",
      description:
        "Language-agnostic code map, no LSP/index. Actions: map, outline, def, refs, related; batch steps with action:run in ONE call. Returns compact locations/[line,kind,name], never file bodies (use read for ranges). path scopes map/refs/def to a folder or picks the outline/related file.",
      promptSnippet: "code: map/outline/def/refs/related; batch with run",
      exposure: "deferred",
      parameters: {
        type: "object",
        required: ["action"],
        additionalProperties: false,
        properties: {
          ...properties,
          steps: {
            type: "array",
            minItems: 1,
            maxItems: 8,
            items: {
              type: "object",
              required: ["action"],
              additionalProperties: false,
              properties: {
                ...properties,
                action: { type: "string", enum: [...STEP_ACTIONS] },
              },
            },
          },
        },
      },
      async execute(_callId, input, signal) {
        const result = await runCodeTool(
          cwd,
          input as unknown as CodeToolInput,
          options,
          signal ?? undefined,
        );
        return {
          content: [{ type: "text", text: JSON.stringify(result) }],
          details: { action: "pi_gui_code" as const },
        };
      },
    });
  };
}
