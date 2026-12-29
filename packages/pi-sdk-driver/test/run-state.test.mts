import assert from "node:assert/strict";
import test from "node:test";
import { isRunActive, transitionRunState } from "../dist/run-state.js";

await test("a run moves from start through Stop to settle without skipping states", () => {
  let state = transitionRunState("idle", "start");
  assert.equal(state, "starting");
  state = transitionRunState(state, "prompt-started");
  assert.equal(state, "running");
  state = transitionRunState(state, "stop-requested");
  assert.equal(state, "stopping");
  state = transitionRunState(state, "stop-confirmed");
  assert.equal(state, "settling");
  state = transitionRunState(state, "settle");
  assert.equal(state, "idle");
});

await test("a failed Stop returns to running and can be retried", () => {
  assert.equal(transitionRunState("stopping", "stop-failed"), "running");
  assert.equal(transitionRunState("running", "stop-requested"), "stopping");
});

await test("unknown events and repeated settles are harmless", () => {
  assert.equal(transitionRunState("idle", "settle"), "idle");
  assert.equal(transitionRunState("running", "prompt-started"), "running");
  assert.equal(transitionRunState(undefined, "settle"), "idle");
  assert.equal(transitionRunState("running", "start"), "running");
});

await test("failure is terminal until a new start, and active states are explicit", () => {
  assert.equal(transitionRunState("starting", "fail"), "failed");
  assert.equal(transitionRunState("failed", "start"), "starting");
  assert.equal(isRunActive("idle"), false);
  assert.equal(isRunActive("failed"), false);
  for (const state of ["starting", "running", "stopping", "settling"] as const)
    assert.equal(isRunActive(state), true, state);
});
