import { readdir, readFile } from "node:fs/promises";
import { isAbsolute, join, matchesGlob, relative, resolve } from "node:path";
import { parseFrontmatter, type ExtensionFactory } from "@earendil-works/pi-coding-agent";

interface PathRule {
  readonly name: string;
  readonly paths: readonly string[];
  readonly body: string;
}

export async function loadPathRules(root: string): Promise<PathRule[]> {
  const directory = join(root, ".pi", "rules");
  const entries = await readdir(directory, { withFileTypes: true, recursive: true }).catch(
    (error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return [];
      throw error;
    },
  );
  const files = entries
    .filter((entry) => entry.isFile() && entry.name.endsWith(".md"))
    .map((entry) => join(entry.parentPath, entry.name))
    .sort();
  const rules: PathRule[] = [];
  for (const file of files) {
    const { frontmatter, body } = parseFrontmatter(await readFile(file, "utf8"));
    const paths = typeof frontmatter.paths === "string" ? [frontmatter.paths] : frontmatter.paths;
    if (!Array.isArray(paths) || !body.trim()) continue;
    const patterns = (paths as unknown[])
      .filter((path): path is string => typeof path === "string" && path.trim() !== "")
      .map((path) => path.trim().replaceAll("\\", "/").replace(/^\.\//, ""));
    if (patterns.length)
      rules.push({
        name: relative(directory, file).replaceAll("\\", "/"),
        paths: patterns,
        body: body.trim(),
      });
  }
  return rules;
}

export function matchPathRules(root: string, file: string, rules: readonly PathRule[]): PathRule[] {
  const path = relative(root, resolve(root, file)).replaceAll("\\", "/");
  if (!path || path === ".." || path.startsWith("../") || isAbsolute(path)) return [];
  return rules.filter((rule) => rule.paths.some((pattern) => matchesGlob(path, pattern)));
}

export function createPathRulesExtension(root: string): ExtensionFactory {
  return (pi) => {
    let rules: Promise<PathRule[]> | undefined;
    let visible = new Set<string>();
    const nestedScopes = new Map<string, Set<string>>();
    const getRules = () => (rules ??= loadPathRules(root));
    pi.on("before_agent_start", () => {
      rules = undefined;
    });

    pi.on("context_with_system", async (event) => {
      visible = new Set();
      const loaded = await getRules();
      if (!loaded.length) return;
      const first = event.messages.findIndex((message) => message.role === "system");
      const system = event.messages[first];
      if (system?.role !== "system") return;
      const activate = (name: string, path: unknown) => {
        if (!["read", "edit", "write"].includes(name) || typeof path !== "string") return;
        for (const rule of matchPathRules(root, path, loaded)) visible.add(rule.name);
      };
      const retainedParents = new Set<string>();
      const reversed = [...event.messages]
        .reverse()
        .findIndex((message) => message.role === "user");
      const start = reversed < 0 ? 0 : event.messages.length - reversed - 1;
      for (const message of event.messages.slice(start)) {
        if (message.role === "toolResult") {
          retainedParents.add(message.toolCallId);
          for (const nested of message.nestedCalls?.calls ?? [])
            activate(nested.name, nested.arguments?.path);
          for (const name of nestedScopes.get(message.toolCallId) ?? []) visible.add(name);
        }
        if (message.role !== "assistant") continue;
        for (const part of message.content) {
          if (part.type === "toolCall") activate(part.name, part.arguments.path);
        }
      }
      for (const key of nestedScopes.keys())
        if (!retainedParents.has(key)) nestedScopes.delete(key);
      if (!visible.size) return;
      const section = loaded
        .filter((rule) => visible.has(rule.name))
        .map((rule) => `## ${rule.name}\nApplies to: ${rule.paths.join(", ")}\n${rule.body}`)
        .join("\n\n");
      const messages = event.messages.slice();
      messages[first] = {
        ...system,
        sections: {
          ...system.sections,
          "project-path-rules": `# Project rules by path\n\n${section}`,
        },
      };
      return { messages };
    });

    pi.on("tool_call", async (event) => {
      if (event.toolName !== "read" && event.toolName !== "edit" && event.toolName !== "write")
        return;
      if (event.toolName === "read" && !event.parentToolCallId) return;
      const path = event.input.path;
      if (typeof path !== "string") return;
      const matched = matchPathRules(root, path, await getRules());
      if (event.parentToolCallId && matched.length) {
        const scopes = nestedScopes.get(event.parentToolCallId) ?? new Set<string>();
        for (const rule of matched) scopes.add(rule.name);
        nestedScopes.set(event.parentToolCallId, scopes);
      }
      if (event.toolName !== "read" && matched.some((rule) => !visible.has(rule.name))) {
        return {
          block: true,
          reason:
            "Project rules for this file were added to context. Review them before retrying the edit.",
        };
      }
    });
  };
}
