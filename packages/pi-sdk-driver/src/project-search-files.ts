import { execFile } from "node:child_process";
import { readdir } from "node:fs/promises";
import { promisify } from "node:util";
import { basename, extname, join } from "node:path";
import { createFindTool } from "@earendil-works/pi-coding-agent";

const exec = promisify(execFile);
const SKIP = new Set([
  ".git",
  ".pi",
  ".qwen",
  ".serena",
  ".codex",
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
  "obj",
  "Library",
  "Temp",
  "Logs",
]);
const TEXT_EXT = new Set(
  ".js .jsx .mjs .cjs .ts .tsx .rs .py .cs .go .java .kt .kts .swift .rb .php .c .h .cc .cpp .hpp .sql .sh .ps1 .html .css .scss .less .vue .svelte .md .mdx .txt .rst .json .toml .yaml .yml .xml .csproj .fsproj .sln .gradle .ini .cfg .graphql .proto .dart .scala .lua .bat .cmd .fish .zsh .bash .r .jl .ex .exs".split(
    " ",
  ),
);

export function searchableProjectFile(path: string): boolean {
  const normalized = path.replaceAll("\\", "/");
  if (/^\/|^[a-z]:|[\r\n\x00]/i.test(normalized)) return false;
  const segments = normalized.split("/");
  if (segments.some((part) => part === ".." || SKIP.has(part))) return false;
  const name = basename(normalized).toLowerCase();
  if (
    /^\.env(?:\.|$)|\.(?:env|pem|key|p12|pfx)$|^(?:auth|credentials|secrets?)(?:[._-].*)?\.(?:json|ya?ml|toml)$/.test(
      name,
    )
  )
    return false;
  if (
    /^(?:package-lock\.json|pnpm-lock\.yaml|yarn\.lock|bun\.lockb?)$/.test(name) ||
    /\.(?:min\.(?:js|css)|map)$/.test(name)
  )
    return false;
  return (
    TEXT_EXT.has(extname(name)) ||
    ["dockerfile", "makefile", ".gitignore", ".ignore", ".gitattributes"].includes(name)
  );
}

export interface ProjectFileList {
  readonly paths: string[];
  readonly truncated: boolean;
  readonly enumerator: "rg" | "sdk-find" | "node";
}

/**
 * Dependency-free fallback for environments where rg or Pi's fd binary is not on
 * PATH (the Electron runtime, for example). It follows the same SKIP set and
 * never follows links, so the fingerprint depends only on project files.
 */
export async function listProjectFilesWithNode(
  root: string,
  signal?: AbortSignal,
): Promise<ProjectFileList> {
  signal?.throwIfAborted();
  // A missing or unreadable root is unavailable coverage, not an empty project.
  await readdir(root, { withFileTypes: true });
  const paths: string[] = [];
  let truncated = false;
  const walk = async (directory: string, prefix: string): Promise<void> => {
    signal?.throwIfAborted();
    if (truncated) return;
    let entries;
    try {
      entries = await readdir(directory, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (truncated) return;
      if (SKIP.has(entry.name)) continue;
      const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        await walk(join(directory, entry.name), relative);
        continue;
      }
      if (!searchableProjectFile(relative)) continue;
      if (entry.isFile()) {
        paths.push(relative);
        if (paths.length > 4000) truncated = true;
      }
    }
  };
  await walk(root, "");
  return {
    paths: paths.sort(),
    truncated,
    enumerator: "node",
  };
}

/** rg honors nested ignore files; no shell, network calls or link following. */
export async function listSearchableProjectFiles(
  root: string,
  signal?: AbortSignal,
): Promise<ProjectFileList> {
  signal?.throwIfAborted();
  try {
    const args = ["--no-config", "--files", "--hidden", "--null", "--no-require-git"];
    for (const name of SKIP) args.push("--glob", `!**/${name}/**`);
    const result = await exec("rg", args, {
      cwd: root,
      windowsHide: true,
      timeout: 5000,
      maxBuffer: 2 * 1024 * 1024,
      ...(signal ? { signal } : {}),
    });
    return {
      paths: result.stdout
        .split("\x00")
        .map((path) => path.replaceAll("\\", "/"))
        .filter(searchableProjectFile)
        .sort(),
      truncated: false,
      enumerator: "rg",
    };
  } catch (error) {
    signal?.throwIfAborted();
    const code = (error as { code?: string | number }).code;
    if (code === 1 && !(error as { stderr?: string }).stderr)
      return { paths: [], truncated: false, enumerator: "rg" };
    if (code !== "ENOENT")
      throw new Error(
        "Project enumeration failed or exceeded its limits. Search a narrower folder with path.",
        { cause: error },
      );
  }
  // Public SDK fallback shares Pi's existing fd installation and ignore behavior.
  const result = await createFindTool(root).execute(
    "project-index-files",
    { pattern: "**", limit: 5000 },
    signal,
  );
  const text = result.content
    .flatMap((part) => (part.type === "text" ? [part.text] : []))
    .join("\n");
  const details = result.details as
    { resultLimitReached?: number; truncation?: { truncated?: boolean } } | undefined;
  return {
    paths: text
      .split(/\r?\n/)
      .map((path) => path.replaceAll("\\", "/"))
      .filter((path) => !path.startsWith("[") && searchableProjectFile(path))
      .sort(),
    truncated: Boolean(details?.resultLimitReached || details?.truncation?.truncated),
    enumerator: "sdk-find",
  };
}
