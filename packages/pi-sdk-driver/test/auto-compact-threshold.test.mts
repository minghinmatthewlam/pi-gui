import test from "node:test";
import assert from "node:assert/strict";
import {
  autoCompactReserveTokens,
  patchAutoCompactSettings,
} from "../dist/auto-compact-threshold.js";
import type { SettingsManager } from "@earendil-works/pi-coding-agent";

type ResolvedCompaction = {
  enabled: boolean;
  reserveTokens: number;
  keepRecentTokens: number;
};

function fakeSettingsManager(resolved: ResolvedCompaction) {
  const state = { calls: 0 };
  const manager = {
    getCompactionSettings() {
      state.calls += 1;
      return { ...resolved };
    },
  };
  return { manager: manager as unknown as SettingsManager, calls: () => state.calls };
}

const MODEL = { provider: "local", id: "test-model", contextWindow: 200_000 };

await test("autoCompactReserveTokens converts a percentage into a token reserve", async () => {
  assert.equal(autoCompactReserveTokens(200_000, 90), 20_000);
  assert.equal(autoCompactReserveTokens(128_000, 75), 32_000);
  assert.equal(autoCompactReserveTokens(100_000, 100), 0);
  assert.equal(autoCompactReserveTokens(50_000, 50), 25_000);
});

await test("patched compaction settings override the reserve and follow live changes", async () => {
  const { manager } = fakeSettingsManager({
    enabled: true,
    reserveTokens: 16_384,
    keepRecentTokens: 20_000,
  });
  let percent: number | undefined = 75;
  patchAutoCompactSettings(manager, () => percent);

  const patched = manager.getCompactionSettings(MODEL);
  assert.equal(patched.reserveTokens, 50_000);
  assert.equal(patched.enabled, true);
  assert.equal(patched.keepRecentTokens, 20_000);

  percent = 90;
  assert.equal(manager.getCompactionSettings(MODEL).reserveTokens, 20_000);
});

await test("patched compaction settings pass pi's resolution through when no threshold is set", async () => {
  const resolved = { enabled: true, reserveTokens: 16_384, keepRecentTokens: 20_000 };
  const { manager } = fakeSettingsManager(resolved);
  patchAutoCompactSettings(manager, () => undefined);

  assert.deepEqual(manager.getCompactionSettings(MODEL), resolved);
});

await test("patched compaction settings pass through without a usable context window", async () => {
  const resolved = { enabled: true, reserveTokens: 16_384, keepRecentTokens: 20_000 };
  const { manager } = fakeSettingsManager(resolved);
  patchAutoCompactSettings(manager, () => 75);

  assert.deepEqual(manager.getCompactionSettings({ provider: "local", id: "m" }), resolved);
  assert.deepEqual(
    manager.getCompactionSettings({ provider: "local", id: "m", contextWindow: 0 }),
    resolved,
  );
});

await test("patching the same settings manager twice does not stack", async () => {
  const { manager, calls } = fakeSettingsManager({
    enabled: true,
    reserveTokens: 16_384,
    keepRecentTokens: 20_000,
  });
  patchAutoCompactSettings(manager, () => 75);
  patchAutoCompactSettings(manager, () => 90);

  const patched = manager.getCompactionSettings(MODEL);
  assert.equal(calls(), 1);
  assert.equal(patched.reserveTokens, 20_000);
});
