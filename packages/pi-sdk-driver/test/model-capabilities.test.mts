import assert from "node:assert/strict";
import test from "node:test";
import { modelCapabilities } from "../dist/model-capabilities.js";

const cloud = "https://opencode.ai/inference/go";

await test("model records carry exactly the effort levels pi can send", () => {
  assert.deepEqual(modelCapabilities({ reasoning: false, baseUrl: cloud }).thinkingLevels, ["off"]);
  assert.deepEqual(modelCapabilities({ reasoning: true, baseUrl: cloud }).thinkingLevels, [
    "off",
    "minimal",
    "low",
    "medium",
    "high",
  ]);
  assert.deepEqual(
    modelCapabilities({
      reasoning: true,
      baseUrl: cloud,
      thinkingLevelMap: { minimal: null, xhigh: "xhigh", max: "max" },
    }).thinkingLevels,
    ["off", "low", "medium", "high", "xhigh", "max"],
  );
});

await test("model records say whether the model is served from this machine", () => {
  assert.equal(
    modelCapabilities({ reasoning: false, baseUrl: "http://127.0.0.1:47831/v1" }).local,
    true,
  );
  assert.equal(modelCapabilities({ reasoning: false, baseUrl: cloud }).local, false);
});
