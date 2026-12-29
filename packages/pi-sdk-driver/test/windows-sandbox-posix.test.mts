import assert from "node:assert/strict";
import test from "node:test";
import { windowsSandboxOperations } from "../dist/windows-sandbox.js";

await test("non-Windows hosts refuse the command instead of silently using the host", async (t) => {
  if (process.platform === "win32") {
    t.skip("Windows uses the native Pi sandbox helper");
    return;
  }
  const operations = windowsSandboxOperations(undefined);
  await assert.rejects(
    operations.exec("echo should-not-run", process.cwd(), {
      onData() {},
      timeout: 1,
    } as never),
    /Pi sandbox is unavailable/,
  );
});
