import type { McpServerExposure, McpServerRecord } from "../../../contracts/ipc";

export const MCP_EXPOSURE_OPTIONS: readonly McpServerExposure[] = [
  "codemode",
  "deferred",
  "direct",
  "hidden",
];

export interface McpPromptCost {
  /** Some tool schema is declared on every request. */
  readonly directTools: boolean;
  /** The compact server line in pi's `mcp_servers` section is present. */
  readonly indirect: boolean;
  /** Approximate tokens of the server line per request; 0 when the server adds no line. */
  readonly catalogTokens: number;
}

/**
 * Approximate prompt cost of a server from its config, mirroring pi's exposure rules:
 * `direct` declares every tool schema, `codemode` and `deferred` keep only the compact
 * `mcp_servers` line, and `hidden` adds nothing. Per-tool overrides can change either way.
 */
export function mcpServerPromptCost(
  server: Pick<McpServerRecord, "name" | "description" | "enabled" | "exposure" | "toolExposure">,
): McpPromptCost {
  if (!server.enabled) return { directTools: false, indirect: false, catalogTokens: 0 };
  const modes = [server.exposure ?? "codemode", ...Object.values(server.toolExposure ?? {})];
  const directTools = modes.includes("direct");
  const indirect = modes.includes("codemode") || modes.includes("deferred");
  if (!indirect) return { directTools, indirect: false, catalogTokens: 0 };
  const namespace = `mcp__${server.name.replaceAll("-", "_")}`;
  const reach = modes.includes("codemode") ? "codemode" : "tool_search";
  const summary = (server.description?.trim().split(/\r?\n/, 1)[0] ?? "").slice(0, 250);
  const line = summary ? `- ${namespace} (${reach}): ${summary}` : `- ${namespace} (${reach})`;
  return { directTools, indirect: true, catalogTokens: Math.max(1, Math.ceil(line.length / 4)) };
}
