import type { ExtensionFactory } from "@earendil-works/pi-coding-agent";
import {
  createBashToolDefinition,
  createEditToolDefinition,
  createReadToolDefinition,
  createWriteToolDefinition,
} from "@earendil-works/pi-coding-agent";
import { agentSelfCheckTool } from "./agent-self-check.js";
import { askUserExtension } from "./ask-user.js";
import { buildStateTool } from "./build-state.js";
import { buildLocalToolGuidance } from "./local-tool-guidance.js";
import { projectCodeExtension } from "./project-code.js";
import { projectDocsExtension } from "./project-docs.js";
import { projectNotesExtension } from "./project-notes-extension.js";
import { projectPointersExtension } from "./project-pointers.js";
import { projectVerificationExtension } from "./project-verification.js";
import { sessionHandoffExtension } from "./session-handoff.js";
import { sessionSearchExtension } from "./session-search.js";
import { taskReadinessExtension } from "./task-readiness.js";

/**
 * Deterministic render of the prompt surface pi-gui owns: its guidance text and the
 * declarations of the tools its extensions register. The fixture test fails when any of
 * this changes silently; regenerating is an explicit, reviewable diff.
 *
 * Deliberately excluded: tools added by the SDK or addon packages (mcp, codemode,
 * tool_search, transcript output), and host tools that need a live Electron runtime
 * (computer_use, thread orchestration). Their declarations are not ours.
 */
export const PROMPT_SURFACE_CWD = "C:/pigui/prompt-surface";

export interface PromptSurfaceTool {
  readonly name: string;
  readonly source: "builtin" | "pigui";
  readonly exposure: "active" | "deferred";
  readonly defaultActive: boolean;
  readonly description: string;
  readonly parameters: unknown;
}

export interface PromptSurface {
  readonly version: 1;
  readonly cwd: string;
  readonly guidance: { readonly full: string; readonly compact: string };
  readonly tools: readonly PromptSurfaceTool[];
}

interface CapturedTool {
  name: string;
  description?: string;
  parameters?: unknown;
  exposure?: string;
  defaultActive?: boolean;
}

/** Runs an extension factory against a stub that only records registered tools. */
function captureTools(factory: ExtensionFactory, out: CapturedTool[]): void {
  const noop = () => undefined;
  const pi = new Proxy(
    {},
    {
      get(_target, property) {
        if (property === "registerTool") return (tool: CapturedTool) => out.push(tool);
        if (property === "getAllTools") return () => [];
        if (property === "on") return () => undefined;
        if (property === "getFlag") return () => undefined;
        return noop;
      },
    },
  );
  Promise.resolve(factory(pi as never) as unknown).catch(() => undefined);
}

function toSurfaceTool(tool: CapturedTool, source: "builtin" | "pigui"): PromptSurfaceTool {
  return {
    name: tool.name,
    source,
    exposure: tool.exposure === "deferred" ? "deferred" : "active",
    defaultActive: tool.defaultActive !== false,
    description: tool.description ?? "",
    parameters: tool.parameters ?? {},
  };
}

export function collectPromptSurface(): PromptSurface {
  const builtin: CapturedTool[] = [
    createReadToolDefinition(PROMPT_SURFACE_CWD) as CapturedTool,
    createBashToolDefinition(PROMPT_SURFACE_CWD) as CapturedTool,
    createEditToolDefinition(PROMPT_SURFACE_CWD) as CapturedTool,
    createWriteToolDefinition(PROMPT_SURFACE_CWD) as CapturedTool,
  ];

  const pigui: CapturedTool[] = [agentSelfCheckTool, buildStateTool as unknown as CapturedTool];
  for (const factory of [
    projectCodeExtension(PROMPT_SURFACE_CWD),
    projectPointersExtension(PROMPT_SURFACE_CWD),
    projectDocsExtension(PROMPT_SURFACE_CWD),
    projectNotesExtension(PROMPT_SURFACE_CWD),
    projectVerificationExtension(PROMPT_SURFACE_CWD),
    askUserExtension,
    taskReadinessExtension,
    sessionHandoffExtension,
    sessionSearchExtension(PROMPT_SURFACE_CWD),
  ]) {
    captureTools(factory, pigui);
  }

  const tools = [
    ...builtin.map((tool) => toSurfaceTool(tool, "builtin")),
    ...pigui.map((tool) => toSurfaceTool(tool, "pigui")),
  ].sort((left, right) => left.name.localeCompare(right.name));

  // task_checklist stays deferred and its guidance appears only when the tool is
  // explicitly activated (an explicit user request or /goal).
  const activeNames = tools
    .filter((tool) => tool.exposure === "active" && tool.defaultActive)
    .map((tool) => tool.name)
    .sort();

  return {
    version: 1,
    cwd: PROMPT_SURFACE_CWD,
    guidance: {
      full: buildLocalToolGuidance(activeNames, {}),
      compact: buildLocalToolGuidance(activeNames, { compact: true }),
    },
    tools,
  };
}

/** Stable JSON: fixture bytes must not depend on key insertion order or formatting drift. */
export function renderPromptSurfaceJson(): string {
  return `${JSON.stringify(collectPromptSurface(), null, 2)}\n`;
}
