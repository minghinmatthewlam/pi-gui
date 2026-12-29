import { expect, test } from "@playwright/test";
import { composerPlaceholderKey } from "../../src/features/conversation/composer-suggestion";

test("composer placeholder follows the session state", () => {
  expect(composerPlaceholderKey({ status: "failed" })).toBe("shell.composer.placeholder.failed");
  expect(composerPlaceholderKey({ lastRunOutcome: "failed" })).toBe(
    "shell.composer.placeholder.failed",
  );
  expect(composerPlaceholderKey({ status: "running" })).toBe("shell.composer.placeholder.running");
  expect(composerPlaceholderKey({ activityPhase: "retrying" })).toBe(
    "shell.composer.placeholder.running",
  );
  expect(composerPlaceholderKey({ lastRunOutcome: "stopped" })).toBe(
    "shell.composer.placeholder.resume",
  );
  expect(composerPlaceholderKey({ lastRunOutcome: "completed" })).toBe(
    "shell.ask.pi.to.inspect.the.repo.run.a.fix.or.continue.the.current.thread",
  );
});
