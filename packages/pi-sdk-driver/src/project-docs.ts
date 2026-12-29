import { readdir, readFile, stat } from "node:fs/promises";
import { join, relative, resolve, sep } from "node:path";
import type { ExtensionFactory } from "@earendil-works/pi-coding-agent";

const README_HEAD_CHARS = 2000;
const MAX_TYPESCRIPT_FILES = 300;
const MAX_SYMBOL_MATCHES = 12;
const MAX_OUTPUT_CHARS = 6000;
const MAX_WALK_UP_LEVELS = 12;

/**
 * project_docs (future-ideas #6, local-first): read documentation for the
 * *installed* package version from node_modules — README head plus .d.ts
 * symbol locations. Version-correct by construction and fully offline;
 * small models otherwise guess library APIs from memory.
 */
export function projectDocsExtension(root: string): ExtensionFactory {
  return (pi) => {
    pi.registerTool({
      name: "project_docs",
      label: "Package docs",
      description:
        "Installed package docs from node_modules at the pinned version: README head and .d.ts symbol locations; check before using a library API.",
      parameters: {
        type: "object",
        required: ["package"],
        properties: {
          package: {
            type: "string",
            description: "Package name (e.g. @scope/pkg)",
          },
          symbol: {
            type: "string",
            description: "Exported symbol in the package's .d.ts files",
          },
        },
      },
      async execute(_callId, input) {
        const params = input as { package?: string; symbol?: string };
        const name = typeof params.package === "string" ? params.package.trim() : "";
        const symbol = typeof params.symbol === "string" ? params.symbol.trim() : "";
        if (!isValidPackageName(name))
          throw new Error("package must be a package name like lodash or @scope/pkg.");
        return readInstalledDocs(root, name, symbol);
      },
    });
  };
}

function isValidPackageName(name: string): boolean {
  if (!name || name.length > 214) return false;
  return name.split("/").every((segment) => /^[@A-Za-z0-9][A-Za-z0-9._-]*$/.test(segment));
}

async function readInstalledDocs(
  root: string,
  name: string,
  symbol: string,
): Promise<{ content: [{ type: "text"; text: string }]; details: Record<string, never> }> {
  try {
    const packageDir = await findInstalledPackage(root, name);
    if (!packageDir)
      return {
        content: [
          {
            type: "text",
            text: `${name} is not installed under ${root} (no node_modules match walking up). Install it or check the name.`,
          },
        ],
        details: {},
      };
    const manifest = await readManifest(packageDir);
    const sections: string[] = [`${manifest ?? name} — installed in ${packageDir}`];
    const readme = await readReadmeHead(packageDir);
    if (readme) sections.push(`README (head):\n${readme}`);
    else sections.push("README: not found in the package.");
    if (symbol) sections.push(await findSymbolLocations(packageDir, symbol));
    const text = sections.join("\n\n");
    return {
      content: [
        {
          type: "text",
          text:
            text.length > MAX_OUTPUT_CHARS
              ? `${text.slice(0, MAX_OUTPUT_CHARS)}\n…[output truncated]`
              : text,
        },
      ],
      details: {},
    };
  } catch (error) {
    return {
      content: [
        {
          type: "text",
          text: `project_docs failed: ${error instanceof Error ? error.message : String(error)}`,
        },
      ],
      details: {},
    };
  }
}

async function findInstalledPackage(root: string, name: string): Promise<string | undefined> {
  let current = resolve(root);
  for (let level = 0; level <= MAX_WALK_UP_LEVELS; level += 1) {
    const candidate = join(current, "node_modules", ...name.split("/"));
    try {
      if ((await stat(candidate)).isDirectory()) return candidate;
    } catch {
      // Not installed at this level; keep walking up.
    }
    const parent = resolve(current, "..");
    if (parent === current) return undefined;
    current = parent;
  }
  return undefined;
}

async function readManifest(packageDir: string): Promise<string | undefined> {
  try {
    const raw = JSON.parse(await readFile(join(packageDir, "package.json"), "utf8")) as {
      name?: unknown;
      version?: unknown;
    };
    if (typeof raw.name === "string" && typeof raw.version === "string")
      return `${raw.name}@${raw.version}`;
  } catch {
    // A manifest problem should not hide the README/docs below.
  }
  return undefined;
}

async function readReadmeHead(packageDir: string): Promise<string | undefined> {
  let readmeName: string | undefined;
  try {
    const entries = await readdir(packageDir);
    readmeName = entries.find((entry) => /^readme(\.(md|txt))?$/i.test(entry));
  } catch {
    return undefined;
  }
  if (!readmeName) return undefined;
  try {
    const raw = await readFile(join(packageDir, readmeName), "utf8");
    const text = raw.replace(/\r\n/g, "\n").trim();
    return text.length > README_HEAD_CHARS
      ? `${text.slice(0, README_HEAD_CHARS)}\n…[README head only]`
      : text;
  } catch {
    return undefined;
  }
}

async function findSymbolLocations(packageDir: string, symbol: string): Promise<string> {
  const files: string[] = [];
  await collectDeclarationFiles(packageDir, packageDir, files);
  if (!files.length) return `Symbol ${symbol}: no .d.ts files in the package (JS-only types?).`;
  const pattern = new RegExp(`\\b${escapeRegExp(symbol)}\\b`);
  const matches: string[] = [];
  for (const file of files) {
    let content: string;
    try {
      content = await readFile(file, "utf8");
    } catch {
      continue;
    }
    const lines = content.split("\n");
    for (let index = 0; index < lines.length; index += 1) {
      if (!pattern.test(lines[index] ?? "")) continue;
      const rel = relative(packageDir, file).split(sep).join("/");
      matches.push(`${rel}:${index + 1}: ${(lines[index] ?? "").trim().slice(0, 200)}`);
      if (matches.length >= MAX_SYMBOL_MATCHES)
        return `Symbol ${symbol} (first ${MAX_SYMBOL_MATCHES} of the matches):\n${matches.join("\n")}`;
    }
  }
  if (!matches.length)
    return `Symbol ${symbol}: not found in the package's .d.ts files; it may come from a dependency or be generated at runtime.`;
  return `Symbol ${symbol}:\n${matches.join("\n")}`;
}

async function collectDeclarationFiles(base: string, dir: string, files: string[]): Promise<void> {
  if (files.length >= MAX_TYPESCRIPT_FILES) return;
  let entries: string[];
  try {
    entries = await readdir(dir);
  } catch {
    return;
  }
  for (const entry of entries) {
    if (files.length >= MAX_TYPESCRIPT_FILES) return;
    const full = join(dir, entry);
    if (entry === "node_modules") continue;
    let info;
    try {
      info = await stat(full);
    } catch {
      continue;
    }
    if (info.isDirectory()) await collectDeclarationFiles(base, full, files);
    else if (entry.endsWith(".d.ts")) files.push(full);
  }
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
