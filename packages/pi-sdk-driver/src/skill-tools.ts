import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import {
  stripFrontmatter,
  type ExtensionAPI,
  type ExtensionFactory,
  type ToolDefinition,
} from "@earendil-works/pi-coding-agent";

export interface DeferredSkillRecord {
  readonly name: string;
  readonly description: string;
  readonly filePath: string;
  readonly baseDir: string;
}

export interface DeferredSkillToolRecord extends DeferredSkillRecord {
  readonly toolName: string;
}

const SKILL_TOOL_PREFIX = "skill_";

/** Stable tool name for a skill (`skill_<ascii-slug>`); ASCII names keep their words. */
export function skillToolName(name: string): string {
  const slug = String(name ?? "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 48);
  if (slug) return `${SKILL_TOOL_PREFIX}${slug}`;
  const digest = createHash("sha1")
    .update(String(name ?? ""))
    .digest("hex")
    .slice(0, 8);
  return `${SKILL_TOOL_PREFIX}${digest}`;
}

/** Assign collision-free tool names in a deterministic order shared by UI and sessions. */
export function assignDeferredSkillToolNames<T extends DeferredSkillRecord>(
  skills: readonly T[],
): Array<T & { readonly toolName: string }> {
  const used = new Set<string>();
  return [...skills]
    .sort((left, right) => {
      if (left.name !== right.name) return left.name < right.name ? -1 : 1;
      if (left.filePath !== right.filePath) return left.filePath < right.filePath ? -1 : 1;
      return 0;
    })
    .map((skill) => {
      const base = skillToolName(skill.name);
      let toolName = base;
      let suffix = 2;
      while (used.has(toolName)) toolName = `${base}_${suffix++}`;
      used.add(toolName);
      return { ...skill, toolName };
    });
}

function escapeAttribute(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

/**
 * A deferred tool that returns one skill's `SKILL.md` instructions. It mirrors pi's
 * `/skill:name` expansion so the model sees the same block and relative-path guidance.
 */
export function createDeferredSkillTool(skill: DeferredSkillToolRecord): ToolDefinition {
  return {
    name: skill.toolName,
    label: `Skill: ${skill.name}`,
    description: `Loads the "${skill.name}" skill instructions.\n\n${skill.description}`,
    exposure: "deferred",
    defaultActive: false,
    parameters: {
      type: "object",
      properties: {
        arguments: {
          type: "string",
          description: "Optional task details or arguments to apply with the skill instructions.",
        },
      },
    },
    async execute(_toolCallId, params: { readonly arguments?: string }) {
      const raw = await readFile(skill.filePath, "utf8");
      const body = stripFrontmatter(raw).trim();
      const block =
        `<skill name="${escapeAttribute(skill.name)}" location="${escapeAttribute(skill.filePath)}">\n` +
        `References are relative to ${skill.baseDir}.\n\n${body}\n</skill>`;
      const args = typeof params.arguments === "string" ? params.arguments.trim() : "";
      return {
        content: [{ type: "text", text: args ? `${block}\n\n${args}` : block }],
        details: { skill: skill.name, filePath: skill.filePath },
      };
    },
  };
}

/**
 * Registers the workspace's deferred skills on session start and before each run. Tools are
 * registered from the list the session's skillsOverride filled, so model access and the
 * registered tools always come from the same exposure decision.
 */
export function createSkillToolsExtension(options: {
  readonly getSkills: () => readonly DeferredSkillRecord[];
}): ExtensionFactory {
  return (pi: ExtensionAPI) => {
    const registered = new Map<string, string>();
    const register = () => {
      for (const skill of assignDeferredSkillToolNames(options.getSkills())) {
        const key = `${skill.filePath}\u0000${skill.description}`;
        if (registered.get(skill.toolName) === key) continue;
        registered.set(skill.toolName, key);
        pi.registerTool(createDeferredSkillTool(skill));
      }
    };
    pi.on("session_start", register);
    pi.on("before_agent_start", register);
  };
}
