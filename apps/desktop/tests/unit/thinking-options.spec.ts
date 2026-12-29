import { expect, test } from "@playwright/test";
import type { RuntimeModelRecord, RuntimeSnapshot } from "@pi-gui/session-driver/runtime-types";
import { thinkingOptionsFor } from "../../src/features/conversation/composer-commands";

function model(
  providerId: string,
  modelId: string,
  thinkingLevels: readonly string[],
): RuntimeModelRecord {
  return {
    providerId,
    providerName: providerId,
    modelId,
    label: modelId,
    available: true,
    authType: "api_key",
    reasoning: thinkingLevels.length > 1,
    supportsImages: false,
    scope: "all",
    thinkingLevels,
    local: false,
  };
}

function runtimeWith(models: readonly RuntimeModelRecord[]): RuntimeSnapshot {
  return {
    workspace: { workspaceId: "thinking-options", path: "/thinking-options" },
    providers: [],
    models,
    skills: [],
    extensions: [],
    settings: { enableSkillCommands: true, enabledModelPatterns: [] },
  };
}

test("effort options are exactly the selected model's levels in pi's order", () => {
  const runtime = runtimeWith([
    model("provider", "xhigh-only", ["off", "high", "xhigh"]),
    model("provider", "plain", ["off"]),
  ]);

  expect(thinkingOptionsFor(runtime, "provider", "xhigh-only").map((o) => o.value)).toEqual([
    "off",
    "high",
    "xhigh",
  ]);
  // A model that cannot reason has nothing to choose, and neither has an unknown model.
  expect(thinkingOptionsFor(runtime, "provider", "plain")).toEqual([]);
  expect(thinkingOptionsFor(runtime, "provider", "missing")).toEqual([]);
  expect(thinkingOptionsFor(undefined, "provider", "xhigh-only")).toEqual([]);
});

test("every level pi can send has a label and a description", () => {
  const runtime = runtimeWith([
    model("provider", "all", ["off", "minimal", "low", "medium", "high", "xhigh", "max"]),
  ]);

  expect(thinkingOptionsFor(runtime, "provider", "all")).toEqual([
    { value: "off", label: "Off", description: "No reasoning; the fastest replies" },
    {
      value: "minimal",
      label: "Minimal",
      description: "The lightest reasoning for simple tasks",
    },
    { value: "low", label: "Low", description: "Fast responses with lighter reasoning" },
    {
      value: "medium",
      label: "Medium",
      description: "Balances speed and reasoning depth for everyday tasks",
    },
    { value: "high", label: "High", description: "Greater reasoning depth for complex problems" },
    {
      value: "xhigh",
      label: "Extra High",
      description: "Extra high reasoning depth for complex problems",
    },
    { value: "max", label: "Max", description: "Maximum reasoning depth for supported models" },
  ]);
});
