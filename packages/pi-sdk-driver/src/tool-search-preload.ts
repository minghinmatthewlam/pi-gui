import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { isSmallContextWindow } from "./context-policy.js";
import { transcriptOutputTool } from "./transcript-output.js";

type SearchTool = Pick<
  ReturnType<ExtensionAPI["getAllTools"]>[number],
  "name" | "exposure" | "description" | "parameters"
>;

/**
 * Conservative schema cost: UTF-8 bytes per token for JSON tool definitions. It deliberately
 * over-counts short identifiers, so a preload never exceeds the requested window share.
 */
const JSON_BYTES_PER_TOKEN = 4;
const DEFAULT_PRELOAD_MIN_WINDOW_TOKENS = 65_536;
const DEFAULT_PRELOAD_MAX_TOKENS = 8_000;
const DEFAULT_PRELOAD_WINDOW_SHARE = 0.05;

/** Default upfront budget for large-window models; explicit .pi/tool-search.json overrides it. */
export function defaultDeferredToolPreloadPercent(contextWindow: number): number {
  if (!Number.isFinite(contextWindow) || contextWindow < DEFAULT_PRELOAD_MIN_WINDOW_TOKENS)
    return 0;
  const budgetTokens = Math.min(
    DEFAULT_PRELOAD_MAX_TOKENS,
    Math.floor(contextWindow * DEFAULT_PRELOAD_WINDOW_SHARE),
  );
  return Math.min(100, (budgetTokens / contextWindow) * 100);
}

export function selectDeferredToolPreload(
  tools: readonly SearchTool[],
  active: readonly string[],
  contextWindow: number,
  thresholdPercent: number,
): string[] {
  if (!(contextWindow > 0) || !Number.isFinite(thresholdPercent) || thresholdPercent <= 0)
    return [];
  const candidates = tools.filter(
    (tool) =>
      tool.exposure === "deferred" &&
      tool.name !== transcriptOutputTool.name &&
      tool.name !== "analyze_image" &&
      // Skill tools are opted into search by the user; preloading them would recreate the
      // catalog cost the user moved out of the prompt.
      !tool.name.startsWith("skill_") &&
      !active.includes(tool.name),
  );
  const budget = Math.floor((contextWindow * Math.min(100, thresholdPercent)) / 100);
  const selected: string[] = [];
  let used = 0;
  for (const tool of candidates) {
    const cost =
      12 +
      Math.ceil(
        Buffer.byteLength(
          JSON.stringify({
            name: tool.name,
            description: tool.description,
            parameters: tool.parameters,
          }),
        ) / JSON_BYTES_PER_TOKEN,
      );
    if (used + cost > budget) continue;
    selected.push(tool.name);
    used += cost;
  }
  return selected;
}

function notifyConfigProblem(
  ctx: {
    readonly ui?: { notify?(message: string, type?: "info" | "warning" | "error"): void };
  },
  message: string,
): void {
  try {
    ctx.ui?.notify?.(message, "warning");
  } catch {
    // A notice must never change tool exposure.
  }
}

/**
 * One exact-name lookup, remembered between its `tool_search` call and its result so the result can
 * be answered deterministically instead of by BM25 rank.
 */
interface ExactLookup {
  readonly name: string;
  readonly description: string;
  readonly exposure: string;
  readonly activeBefore: readonly string[];
  readonly wasActive: boolean;
}

export function installToolSearchPreload(pi: ExtensionAPI): void {
  const exactLookups = new Map<string, ExactLookup>();
  pi.on("tool_call", (event, ctx) => {
    if (event.toolName !== "tool_search" || !ctx.model) return;
    const input = event.input as { query?: unknown; limit?: unknown };
    if (typeof input.query !== "string") return;
    const query = input.query.trim();
    // A query that is exactly one registered tool name is not a search: BM25 can rank another
    // tool first, or return nothing at all because the named tool was just activated and is no
    // longer a candidate. The model then reports the tool as missing (session 01a26f09 and the
    // adaptation A/B runs). Resolve it here and answer from the tool registry.
    if (query && !/\s/.test(query) && typeof event.toolCallId === "string") {
      const match = pi
        .getAllTools()
        .find((tool) => tool.name.toLowerCase() === query.toLowerCase());
      if (match) {
        const active = [...pi.getActiveTools()];
        exactLookups.set(event.toolCallId, {
          name: match.name,
          description: match.description ?? "",
          exposure: match.exposure ?? "direct",
          activeBefore: active,
          wasActive: active.includes(match.name),
        });
        if (exactLookups.size > 32) exactLookups.delete(exactLookups.keys().next().value!);
        if (input.limit === undefined) input.limit = 1;
        return;
      }
    }
    const words = new Set(input.query.match(/[A-Za-z0-9_]+/g));
    const named = pi
      .getAllTools()
      .filter((tool) => words.has(tool.name) && tool.exposure === "deferred");
    // A multi-word query stays a search, but a named tool must be loadable: activate it before
    // the search runs, since the ranker may skip it.
    if (named.length && pi.getActiveTools && pi.setActiveTools) {
      const active = pi.getActiveTools();
      const missing = named.map((tool) => tool.name).filter((name) => !active.includes(name));
      if (missing.length) pi.setActiveTools([...active, ...missing]);
    }
    if (input.limit !== undefined) return;
    if (named.length === 1) input.limit = Math.min(2, pi.getAllTools().length);
    else if (isSmallContextWindow(ctx.model.contextWindow)) input.limit = 1;
  });
  pi.on("tool_result", (event) => {
    if (event.toolName !== "tool_search") return;
    const lookup = exactLookups.get(event.toolCallId);
    if (!lookup) return;
    exactLookups.delete(event.toolCallId);
    // Keep exactly the requested tool active: whatever BM25 activated alongside it would only add
    // schema cost and noise to the next call.
    const target = lookup.wasActive
      ? [...lookup.activeBefore]
      : [...new Set([...lookup.activeBefore, lookup.name])];
    const current = pi.getActiveTools();
    if (current.length !== target.length || current.some((name) => !target.includes(name)))
      pi.setActiveTools?.(target);
    const firstLine = lookup.description.trim().split(/\r?\n/)[0] ?? "";
    const text = lookup.wasActive
      ? `\`${lookup.name}\` is already available in this turn; call it directly.`
      : lookup.exposure === "deferred" || lookup.exposure === "codemode"
        ? `Loaded 1 tool. It is available from your next call:\n- ${lookup.name}: ${firstLine}`
        : `\`${lookup.name}\` is already declared to you; call it instead of searching.`;
    return {
      content: [{ type: "text", text }],
      details: { loaded: lookup.wasActive ? [] : [lookup.name] },
    };
  });
  let checked = false;
  pi.on("session_start", () => {
    checked = false;
  });
  pi.on("before_agent_start", async (_event, ctx) => {
    if (checked || !ctx.model) return;
    const active = pi.getActiveTools();
    if (!active.includes("tool_search")) return;
    checked = true;
    let preloadPercent: number;
    let automaticPreload = false;
    try {
      const raw = await readFile(join(ctx.cwd, ".pi", "tool-search.json"), "utf8");
      let settings: unknown;
      try {
        settings = JSON.parse(raw);
      } catch {
        notifyConfigProblem(ctx, "Ignoring .pi/tool-search.json: the file is not valid JSON.");
        return;
      }
      if (!settings || typeof settings !== "object" || !("preloadPercent" in settings)) return;
      const configured = (settings as { preloadPercent?: unknown }).preloadPercent;
      if (typeof configured !== "number" || !Number.isFinite(configured)) {
        notifyConfigProblem(
          ctx,
          "Ignoring .pi/tool-search.json: preloadPercent must be a number from 0 to 100.",
        );
        return;
      }
      if (configured < 0 || configured > 100) {
        notifyConfigProblem(
          ctx,
          `Ignoring .pi/tool-search.json: preloadPercent ${configured} is outside 0-100.`,
        );
        return;
      }
      preloadPercent = configured;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
        const detail = error instanceof Error ? error.message : String(error);
        notifyConfigProblem(ctx, `Ignoring .pi/tool-search.json: ${detail}.`);
        return;
      }
      preloadPercent = defaultDeferredToolPreloadPercent(ctx.model.contextWindow);
      automaticPreload = true;
    }
    if (preloadPercent <= 0) return;
    const allTools = pi.getAllTools();
    // Automatic preload covers built-in/PIGUI tools only. MCP tools keep their configured
    // deferred exposure and are loaded explicitly through tool_search.
    const candidates = automaticPreload
      ? allTools.filter((tool) => !tool.name.startsWith("mcp__"))
      : allTools;
    const names = selectDeferredToolPreload(
      candidates,
      active,
      ctx.model.contextWindow,
      preloadPercent,
    );
    if (names.length) pi.setActiveTools([...active, ...names]);
  });
}
