import { expect, test } from "@playwright/test";
import { mcpServerPromptCost } from "../../src/features/settings/mcp-exposure";

test("MCP prompt cost follows server exposure and per-tool overrides", () => {
  const base = {
    name: "sprite",
    description: "Pixel art\nsecond line",
    enabled: true,
  };

  const deferred = mcpServerPromptCost({ ...base, exposure: "deferred" });
  expect(deferred).toEqual({
    directTools: false,
    indirect: true,
    catalogTokens: Math.ceil("- mcp__sprite (tool_search): Pixel art".length / 4),
  });

  const codemode = mcpServerPromptCost({ ...base, exposure: undefined });
  expect(codemode.indirect).toBe(true);
  expect(codemode.catalogTokens).toBe(Math.ceil("- mcp__sprite (codemode): Pixel art".length / 4));

  expect(mcpServerPromptCost({ ...base, exposure: "hidden" })).toEqual({
    directTools: false,
    indirect: false,
    catalogTokens: 0,
  });
  expect(mcpServerPromptCost({ ...base, exposure: "direct" })).toEqual({
    directTools: true,
    indirect: false,
    catalogTokens: 0,
  });
  expect(
    mcpServerPromptCost({
      ...base,
      exposure: "deferred",
      toolExposure: { write_marker: "direct" },
    }),
  ).toEqual({
    directTools: true,
    indirect: true,
    catalogTokens: deferred.catalogTokens,
  });
  expect(
    mcpServerPromptCost({
      ...base,
      exposure: "direct",
      toolExposure: { "quiet_*": "hidden" },
    }),
  ).toEqual({ directTools: true, indirect: false, catalogTokens: 0 });
  expect(mcpServerPromptCost({ ...base, enabled: false, exposure: "direct" })).toEqual({
    directTools: false,
    indirect: false,
    catalogTokens: 0,
  });
});
