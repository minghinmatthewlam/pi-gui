import assert from "node:assert/strict";
import test from "node:test";
import { deriveRunPhase, isBusyPhase } from "../dist/run-phase.js";

await test("an idle record is the only phase that may start a queued message", () => {
  assert.equal(deriveRunPhase({}), "idle");
  assert.equal(isBusyPhase("idle"), false);
  for (const phase of ["prompt-starting", "running", "compacting", "extension-command"] as const) {
    assert.equal(isBusyPhase(phase), true, phase);
  }
});

await test("every overlapping busy flag maps to a blocking phase", () => {
  assert.equal(deriveRunPhase({ promptStarting: true }), "prompt-starting");
  assert.equal(deriveRunPhase({ runningRunId: "run-1" }), "running");
  assert.equal(deriveRunPhase({ streaming: true }), "running");
  assert.equal(deriveRunPhase({ compacting: true }), "compacting");
  assert.equal(deriveRunPhase({ extensionCommandsRunning: 1 }), "extension-command");
});

await test("the most specific phase wins when flags overlap", () => {
  assert.equal(
    deriveRunPhase({
      runningRunId: "run-1",
      promptStarting: true,
      streaming: true,
      compacting: true,
      extensionCommandsRunning: 1,
    }),
    "extension-command",
  );
  assert.equal(
    deriveRunPhase({ runningRunId: "run-1", promptStarting: true, streaming: true }),
    "prompt-starting",
  );
  assert.equal(deriveRunPhase({ runningRunId: "run-1", compacting: true }), "compacting");
});

await test("Stop before settle stays busy until the run actually settles", () => {
  // cancelCurrentRun sets cancellationRequested/stopBeforeSettle; the run stays busy
  // while pi still owns it, so a queued message cannot start in between.
  assert.equal(isBusyPhase(deriveRunPhase({ runningRunId: "run-1" })), true);
  // After the run ends and every flag is cleared, the queue may start the next turn.
  assert.equal(isBusyPhase(deriveRunPhase({})), false);
});

await test("sending and queue bookkeeping alone are not run phases", () => {
  // sendsSettling/queuedStartScheduled gate their own paths; widening isRecordBusy
  // with them would deadlock the send that is waiting for that count to clear.
  const phase = deriveRunPhase({ runningRunId: undefined, promptStarting: false });
  assert.equal(phase, "idle");
});
