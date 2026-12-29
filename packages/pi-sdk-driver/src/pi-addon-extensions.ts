import {
  createCodemodeExtension,
  createGrepToolDefinition,
  createMcpExtension,
  createToolSearchExtension,
  type InlineExtension,
} from "@earendil-works/pi-coding-agent";
import { transcriptOutputTool } from "./transcript-output.js";
import { agentSelfCheckTool } from "./agent-self-check.js";
import { buildStateTool } from "./build-state.js";
import { installToolSearchPreload } from "./tool-search-preload.js";
import { installCodeModeRouting } from "./code-mode-routing.js";

export interface PiAddonExtensionOptions {
  /** Opens an MCP server's sign-in page; pi opens the platform browser when omitted. */
  readonly openUrl?: (url: string) => void;
}

export function prioritizeTranscriptOutputSearch<T>(params: T, candidates: readonly string[]): T {
  const name = transcriptOutputTool.name;
  if (
    !params ||
    typeof params !== "object" ||
    !("query" in params) ||
    typeof params.query !== "string" ||
    ("limit" in params && params.limit !== undefined) ||
    !candidates.includes(name)
  )
    return params;
  const terms: string[] = params.query.trim().match(/[\w-]+/g) ?? [];
  if (
    terms[0] !== name ||
    candidates.some((candidate) => candidate !== name && terms.includes(candidate))
  ) {
    return params;
  }
  return { ...params, query: name, limit: 1 };
}

/**
 * pi's own add-ons, handed to pi the way its CLI does (`dist/extensions/index.js`), so pi loads
 * them as `builtin:<name>` and a `-builtin:<name>` `extensions` setting leaves one out. The names
 * must match pi's. Kept apart from pi-gui's own built-ins, whose gating drops these flags.
 */
const PI_ADDONS = [
  {
    name: "mcp",
    displayName: "MCP servers",
    description: "Connects the MCP servers in mcp.json and adds /mcp",
    create: (options: PiAddonExtensionOptions) =>
      createMcpExtension(options.openUrl ? { openUrl: options.openUrl } : {}),
  },
  {
    name: "codemode",
    displayName: "Code mode",
    description: "Lets the model run scripts that call tools, including MCP tools",
    create: () => {
      const create = createCodemodeExtension();
      return (pi: Parameters<typeof create>[0]) => {
        installCodeModeRouting(pi);
        return create(pi);
      };
    },
  },
  {
    name: "tool-search",
    displayName: "Tool search",
    description: "Lets the model find and load tools on demand",
    create: () => {
      const create = createToolSearchExtension();
      return (pi: Parameters<typeof create>[0]) => {
        installToolSearchPreload(pi);
        pi.registerTool(transcriptOutputTool);
        pi.registerTool(agentSelfCheckTool);
        pi.registerTool(buildStateTool);
        const grep = createGrepToolDefinition(".");
        pi.registerTool({
          ...grep,
          exposure: "deferred",
          defaultActive: false,
          execute(callId, params, signal, onUpdate, ctx) {
            return createGrepToolDefinition(ctx.cwd).execute(callId, params, signal, onUpdate, ctx);
          },
        });
        return create({
          ...pi,
          registerTool: (definition) => {
            pi.registerTool({
              ...compactAddonToolDefinition(definition),
              defaultActive: true,
              execute(callId, params, signal, onUpdate, ctx) {
                const active = pi.getActiveTools();
                const localParams = ctx.model
                  ? prioritizeTranscriptOutputSearch(
                      params,
                      pi
                        .getAllTools()
                        .filter(
                          (tool) =>
                            (tool.exposure === "deferred" || tool.exposure === "codemode") &&
                            !active.includes(tool.name),
                        )
                        .map((tool) => tool.name),
                    )
                  : params;
                return definition.execute(callId, localParams, signal, onUpdate, ctx);
              },
            });
          },
        });
      };
    },
  },
] as const;

const TOOL_SEARCH_DESCRIPTION =
  "# Tool discovery\n\nFind deferred tools (including MCP) by BM25 and load matches for the next call. Search by keywords or exact tool name; never invent tools.";

/** Shorten the fixed discovery schema without changing its accepted parameters. */
function compactAddonToolDefinition<
  T extends {
    readonly name?: unknown;
    readonly description?: unknown;
    readonly parameters?: unknown;
  },
>(definition: T): T {
  if (definition.name !== "tool_search" || typeof definition.description !== "string")
    return definition;
  const parameters = definition.parameters as
    | {
        properties?: {
          query?: { description?: string } & Record<string, unknown>;
          limit?: { description?: string } & Record<string, unknown>;
        };
      }
    | undefined;
  const properties = parameters?.properties;
  return {
    ...definition,
    description: TOOL_SEARCH_DESCRIPTION,
    ...(properties
      ? {
          parameters: {
            ...parameters,
            properties: {
              ...properties,
              ...(properties.query
                ? { query: { ...properties.query, description: "Keywords or exact tool name." } }
                : {}),
              ...(properties.limit
                ? { limit: { ...properties.limit, description: "Max matches (default 8)." } }
                : {}),
            },
          },
        }
      : {}),
  } as T;
}

export const PI_ADDON_EXTENSION_NAMES: readonly string[] = PI_ADDONS.map((addon) => addon.name);
const toolSearchAddon = PI_ADDONS.find((addon) => addon.name === "tool-search");
if (!toolSearchAddon) {
  throw new Error("The pi tool-search addon is missing from PI_ADDONS.");
}
export const localToolSearchExtension = toolSearchAddon.create();

export const BUILTIN_EXTENSION_PATH_PREFIX = "builtin:";

export function isBuiltinExtensionPath(path: string): boolean {
  return path.startsWith(BUILTIN_EXTENSION_PATH_PREFIX);
}

export function piAddonExtensions(options: PiAddonExtensionOptions = {}): InlineExtension[] {
  return PI_ADDONS.map((addon) => ({
    name: addon.name,
    factory: addon.create(options),
    builtin: true,
    replaceable: true,
  }));
}

/** Settings name and description for a `builtin:<name>` path of one of pi's add-ons. */
export function piAddonDisplay(
  path: string,
): { readonly displayName: string; readonly description: string } | undefined {
  const addon = PI_ADDONS.find((entry) => `${BUILTIN_EXTENSION_PATH_PREFIX}${entry.name}` === path);
  return addon && { displayName: addon.displayName, description: addon.description };
}
