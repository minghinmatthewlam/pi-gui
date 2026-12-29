import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { ToolDefinition } from "@earendil-works/pi-coding-agent";
import {
  cachedVerificationMessage,
  failedVerificationCacheKey,
  firstVerificationFailure,
  truncateCachedOutput,
  VerificationCheckCache,
  VerificationFailureCache,
  verificationCacheKey,
} from "../dist/verification-check-cache.js";
import {
  createAgentPermissionPolicy,
  installPermissionShellTools,
} from "../dist/agent-permissions.js";

await test("only verification commands get a cache key and keys include cwd", () => {
  assert.equal(verificationCacheKey("echo hello", "C:/work"), undefined);
  assert.ok(verificationCacheKey("cargo test --quiet", "C:/work/a"));
  assert.notEqual(
    verificationCacheKey("cargo test --quiet", "C:/work/a"),
    verificationCacheKey("cargo test --quiet", "C:/work/b"),
  );
  assert.equal(
    verificationCacheKey("cargo   test --quiet", "C:/work/a"),
    verificationCacheKey("cargo test --quiet", "C:/work/a"),
  );
});

await test("leading directory change shares a verification cache key", () => {
  assert.equal(
    verificationCacheKey(
      "cd D:/Projects/SusukiGame; cargo test --release --manifest-path Games/bullet-and-blight/Cargo.toml",
      "D:/Projects/SusukiGame",
    ),
    verificationCacheKey(
      "cargo test --release --manifest-path Games/bullet-and-blight/Cargo.toml",
      "D:/Projects/SusukiGame",
    ),
  );
  assert.equal(
    verificationCacheKey("Set-Location apps/desktop; pnpm run typecheck", "D:/work/apps/desktop"),
    verificationCacheKey("pnpm run typecheck", "D:/work/apps/desktop"),
  );
});

await test("cache hits require the same workspace fingerprint and clear resets entries", () => {
  const cache = new VerificationCheckCache();
  const key = verificationCacheKey("cargo test", "C:/work")!;
  cache.set(key, {
    fingerprint: "fp-1",
    output: "test result: ok. 1 passed; 0 failed; 0 ignored;",
    literalOutputLength: 51,
    cachedAt: "2026-12-15T00:00:00.000Z",
    exitCode: 0,
  });
  assert.equal(cache.get(key, "fp-1")?.exitCode, 0);
  assert.equal(cache.get(key, "fp-2"), undefined);
  assert.equal(cache.get(key, "fp-1"), undefined, "mismatch evicts the stale entry");
  cache.set(key, {
    fingerprint: "fp-1",
    output: "",
    literalOutputLength: 0,
    cachedAt: "2026-12-15T00:00:00.000Z",
    exitCode: 0,
  });
  cache.clear();
  assert.equal(cache.size, 0);
});

await test("cache hits are invalidated by a newer source mutation generation", () => {
  const cache = new VerificationCheckCache();
  const key = verificationCacheKey("cargo test", "C:/work")!;
  cache.set(key, {
    fingerprint: "fp-1",
    output: "1 passed",
    literalOutputLength: 8,
    cachedAt: "2026-12-15T00:00:00.000Z",
    exitCode: 0,
    sourceGeneration: 1,
  });
  assert.equal(cache.get(key, "fp-1", 1)?.exitCode, 0);
  assert.equal(cache.get(key, "fp-1", 2), undefined);
  assert.equal(cache.size, 0, "generation mismatch evicts the stale entry");
});

await test("cached output is bounded and the message names the cached result", () => {
  const output = "x".repeat(20_000);
  const truncated = truncateCachedOutput(output);
  assert.equal(truncated.literalLength, 20_000);
  assert.ok(truncated.text.length < 12_300);
  assert.match(truncated.text, /Cached output truncated to last 12000 chars/);
  const message = cachedVerificationMessage(
    {
      fingerprint: "fp",
      output: "test result: ok. 2 passed; 0 failed; 0 ignored;",
      literalOutputLength: 47,
      cachedAt: "2026-12-15T00:00:00.000Z",
      exitCode: 0,
    },
    "cargo test",
  );
  assert.match(message, /already succeeded on an unchanged workspace/);
  assert.match(message, /no shell rerun was performed/);
  assert.match(message, /test result: ok\. 2 passed/);
});

await test("the first failure extractor returns the first failing test and assertion within bounds", () => {
  const sample = [
    "✔ passes first (1ms)",
    "✖ fails visibly (2ms)",
    "ℹ tests 2",
    "ℹ pass 1",
    "ℹ fail 1",
    "",
    "✖ failing tests:",
    "",
    "test at test\\card.test.js:5:1",
    "✖ fails visibly (2ms)",
    "  AssertionError [ERR_ASSERTION]: 404 !== 200",
    "    at TestContext.<anonymous> (test/card.test.js:7:5)",
    "  {",
    "    actual: 404,",
    "    expected: 200",
    "  }",
    "",
    "test at test\\other.test.js:9:1",
    "✖ second failure",
    "Command exited with code 1",
  ].join("\n");
  const excerpt = firstVerificationFailure(sample);
  assert.match(excerpt, /fails visibly/);
  assert.match(excerpt, /AssertionError/);
  assert.doesNotMatch(excerpt, /second failure|Command exited/);
  assert.ok(excerpt.length <= 900);
  const long = firstVerificationFailure(`✖ ${"x".repeat(5000)}\n  Error: cause`);
  assert.ok(long.length <= 900);
});

await test("failed verification cache is bounded and keyed by target, fingerprint and generation", () => {
  const cache = new VerificationFailureCache();
  const command = "node --test test/card.test.js";
  const key = failedVerificationCacheKey(command, "C:/work")!;
  assert.equal(key, failedVerificationCacheKey(command + " --test-reporter=spec", "C:/work"));
  assert.notEqual(
    key,
    failedVerificationCacheKey("$env:MODE='alt'; " + command, "C:/work"),
    "environment change is a fresh diagnostic",
  );
  cache.set(key, {
    fingerprint: "fp-1",
    output: "✖ fails",
    literalOutputLength: 7,
    firstFailure: "✖ fails",
    cachedAt: "2026-12-21T00:00:00.000Z",
    exitCode: 1,
    callId: "call-a",
    sourceGeneration: 1,
  });
  assert.equal(cache.get(key, "fp-1", 1)?.callId, "call-a");
  assert.equal(cache.noteReuse(key), 1);
  assert.equal(cache.noteReuse(key), 2);
  cache.set(key, {
    fingerprint: "fp-1",
    output: "new failure",
    literalOutputLength: 11,
    firstFailure: "Error: new failure",
    cachedAt: "2026-12-21T00:00:01.000Z",
    exitCode: 1,
    callId: "call-b",
    sourceGeneration: 1,
  });
  assert.equal(cache.noteReuse(key), 1, "a fresh failure resets the repeated-hit counter");
  assert.equal(cache.get(key, "fp-1", 2), undefined);
  assert.equal(cache.size, 0);
});

await test(
  "a repeated failing verification returns the prior call, exit code and first failure without rerunning",
  { skip: process.platform !== "win32" },
  async () => {
    const root = await mkdtemp(join(tmpdir(), "pi-gui-fail-cache-"));
    const marker = join(tmpdir(), `pi-gui-fail-marker-${process.pid}-${Date.now()}.txt`);
    const inheritedTestContext = process.env.NODE_TEST_CONTEXT;
    // The parent node --test sets NODE_TEST_CONTEXT; a nested node --test would skip its files.
    delete process.env.NODE_TEST_CONTEXT;
    try {
      await mkdir(join(root, "test"));
      await writeFile(join(root, "input.txt"), "fail\n");
      const failing = [
        'import test from "node:test";',
        'import { appendFileSync, readFileSync } from "node:fs";',
        'test("fails visibly", () => {',
        `  appendFileSync(${JSON.stringify(marker)}, "x");`,
        '  if (readFileSync("input.txt", "utf8").trim() === "pass") return;',
        '  throw new Error("EXPECTED_FAILURE_MARKER");',
        "});",
        "",
      ].join("\n");
      await writeFile(join(root, "test", "fail.test.js"), failing);
      const tools = new Map<string, ToolDefinition>();
      const handlers = new Map<string, (event: unknown) => unknown>();
      const policy = createAgentPermissionPolicy(root, { getMode: () => "full" });
      installPermissionShellTools(
        {
          on(name: string, handler: (event: unknown) => unknown) {
            handlers.set(name, handler);
          },
          registerTool(tool: ToolDefinition) {
            tools.set(tool.name, tool);
          },
        } as never,
        policy,
      );
      const shell = tools.get("powershell")!;
      const ctx = {
        cwd: root,
        hasUI: false,
        sessionManager: { getSessionId: () => "test", getSessionFile: () => undefined },
      } as never;
      const command = "node --test test/fail.test.js";
      const first = await shell.execute(
        "fail-1",
        { command, timeout: 20 },
        undefined,
        undefined,
        ctx,
      );
      assert.equal(first.isError, true);
      assert.equal((first.structuredContent as { exit_code?: number })?.exit_code, 1);
      assert.equal(
        (first.details as { piGuiShell?: { exitCode?: number } }).piGuiShell?.exitCode,
        1,
      );
      assert.equal(await readFile(marker, "utf8"), "x");

      const cached = await shell.execute(
        "fail-2",
        { command: "node --test --test-reporter=spec test/fail.test.js", timeout: 20 },
        undefined,
        undefined,
        ctx,
      );
      const cachedText = JSON.stringify(cached.content);
      assert.equal(cached.isError, true);
      assert.match(cachedText, /Cached failure: call fail-1, exit 1; no rerun/);
      assert.match(cachedText, /EXPECTED_FAILURE_MARKER/);
      assert.match(cachedText, /Open log: transcript_output\(/);
      assert.match(cachedText, /edit the source, or report blocker/);
      assert.ok(cachedText.length < 700, `first cached hit is short (${cachedText.length})`);
      assert.equal((cached.structuredContent as { exit_code?: number })?.exit_code, 1);
      assert.equal(
        (cached.details as { piGuiShell?: { exitCode?: number } }).piGuiShell?.exitCode,
        1,
      );
      assert.equal(
        (
          cached.details as {
            piGuiVerificationFailureReuse?: { sourceCallId?: string; reuseCount?: number };
          }
        ).piGuiVerificationFailureReuse?.sourceCallId,
        "fail-1",
      );
      assert.equal(
        (cached.details as { piGuiVerificationFailureReuse?: { reuseCount?: number } })
          .piGuiVerificationFailureReuse?.reuseCount,
        1,
      );
      assert.equal(await readFile(marker, "utf8"), "x", "cache hit must not execute the test");

      const cachedAgain = await shell.execute(
        "fail-3",
        { command: "node --test test/fail.test.js", timeout: 20 },
        undefined,
        undefined,
        ctx,
      );
      const repeatText = JSON.stringify(cachedAgain.content);
      assert.equal(cachedAgain.isError, true);
      assert.match(repeatText, /Cached failure unchanged: call fail-1, exit 1/);
      assert.doesNotMatch(repeatText, /First error:/);
      assert.ok(repeatText.length < cachedText.length, "repeat hit drops the repeated explanation");
      assert.equal(
        (cachedAgain.details as { piGuiVerificationFailureReuse?: { reuseCount?: number } })
          .piGuiVerificationFailureReuse?.reuseCount,
        2,
      );
      assert.equal(await readFile(marker, "utf8"), "x", "repeat cache hit does not execute");

      const envChanged = await shell.execute(
        "fail-env",
        { command: "$env:FAIL_MODE='alt'; node --test test/fail.test.js", timeout: 20 },
        undefined,
        undefined,
        ctx,
      );
      assert.equal(envChanged.isError, true);
      assert.doesNotMatch(JSON.stringify(envChanged.content), /Cached failure/);
      assert.equal(await readFile(marker, "utf8"), "xx", "environment change runs fresh");

      await writeFile(join(root, "test", "fail.test.js"), `${failing}\n// edited source\n`);
      const sourceChanged = await shell.execute(
        "fail-source",
        { command, timeout: 20 },
        undefined,
        undefined,
        ctx,
      );
      assert.equal(sourceChanged.isError, true);
      assert.doesNotMatch(JSON.stringify(sourceChanged.content), /Cached failure/);
      assert.equal(
        await readFile(marker, "utf8"),
        "xxx",
        "a source edit runs a failed check fresh",
      );

      await writeFile(join(root, "input.txt"), "pass\n");
      const fresh = await shell.execute(
        "pass-1",
        { command, timeout: 20 },
        undefined,
        undefined,
        ctx,
      );
      assert.notEqual(fresh.isError, true);
      assert.equal((fresh.structuredContent as { exit_code?: number })?.exit_code, 0);
      assert.doesNotMatch(JSON.stringify(fresh.content), /Cached failure/);
      assert.equal(await readFile(marker, "utf8"), "xxxx", "changed input data runs fresh");
    } finally {
      if (inheritedTestContext === undefined) delete process.env.NODE_TEST_CONTEXT;
      else process.env.NODE_TEST_CONTEXT = inheritedTestContext;
      await rm(root, { recursive: true, force: true });
      await rm(marker, { force: true });
    }
  },
);

await test("a repeated successful check does not rerun the shell until files change", async () => {
  if (process.platform !== "win32") return; // uses the real PowerShell tool path
  const root = await mkdtemp(join(tmpdir(), "pi-gui-verification-cache-"));
  try {
    await writeFile(
      join(root, "Cargo.toml"),
      '[package]\nname = "cache-smoke"\nversion = "0.1.0"\nedition = "2021"\n',
    );
    await mkdir(join(root, "src"));
    await writeFile(join(root, "src", "main.rs"), "fn main() {}\n");
    await writeFile(join(root, "state.txt"), "one\n");
    const tools = new Map<string, ToolDefinition>();
    const handlers = new Map<string, (event: unknown) => unknown>();
    const policy = createAgentPermissionPolicy(root, { getMode: () => "full" });
    installPermissionShellTools(
      {
        on(name: string, handler: (event: unknown) => unknown) {
          handlers.set(name, handler);
        },
        registerTool(tool: ToolDefinition) {
          tools.set(tool.name, tool);
        },
      } as never,
      policy,
    );
    const shell = tools.get("powershell")!;
    const ctx = {
      cwd: root,
      hasUI: false,
      sessionManager: { getSessionId: () => "test", getSessionFile: () => undefined },
    } as never;
    const command = "cargo fmt --check";
    const first = await shell.execute("first", { command, timeout: 20 }, undefined, undefined, ctx);
    assert.doesNotMatch(JSON.stringify(first.content), /Cached verification result/);

    const second = await shell.execute(
      "second",
      { command, timeout: 20 },
      undefined,
      undefined,
      ctx,
    );
    assert.match(JSON.stringify(second.content), /Cached verification result/);
    assert.equal(
      (second.details as { piGuiVerificationCache?: { hit?: boolean } }).piGuiVerificationCache
        ?.hit,
      true,
    );
    assert.equal((second.details as { piGuiShell?: { cwd?: string } }).piGuiShell?.cwd, root);

    // A planned edit/write in the same batch bumps the mutation generation; the cached
    // result from before the edit must not be served even when the fingerprint matched.
    policy.bumpSourceMutationGeneration();
    const afterMutation = await shell.execute(
      "after-mutation",
      { command, timeout: 20 },
      undefined,
      undefined,
      ctx,
    );
    assert.doesNotMatch(JSON.stringify(afterMutation.content), /Cached verification result/);
    const cachedAfterMutation = await shell.execute(
      "after-mutation-cache",
      { command, timeout: 20 },
      undefined,
      undefined,
      ctx,
    );
    assert.match(JSON.stringify(cachedAfterMutation.content), /Cached verification result/);

    handlers.get("before_agent_start")?.({ messageType: "user" });
    const afterNewTurn = await shell.execute(
      "after-new-turn",
      { command, timeout: 20 },
      undefined,
      undefined,
      ctx,
    );
    assert.doesNotMatch(JSON.stringify(afterNewTurn.content), /Cached verification result/);

    await writeFile(join(root, "state.txt"), "two\n");
    const third = await shell.execute("third", { command, timeout: 20 }, undefined, undefined, ctx);
    assert.doesNotMatch(JSON.stringify(third.content), /Cached verification result/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
