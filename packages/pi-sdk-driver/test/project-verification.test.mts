import assert from "node:assert/strict";
import { mkdtemp, writeFile, mkdir, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { ToolDefinition, ExtensionFactory } from "@earendil-works/pi-coding-agent";

await test("local-only project scripts cannot bypass shell confirmation", async () => {
  const { projectVerificationExtension } = await import("../dist/project-verification.js");
  const root = await mkdtemp(join(tmpdir(), "pi-check-policy-"));
  await writeFile(
    join(root, "package.json"),
    JSON.stringify({ scripts: { test: 'node -e "process.exit(0)"' } }),
  );
  let tool: ToolDefinition | undefined;
  await projectVerificationExtension(root)({
    registerTool(value: ToolDefinition) {
      tool = value;
    },
  } as never);
  const prior = process.env.PI_GUI_LOCAL_ONLY;
  process.env.PI_GUI_LOCAL_ONLY = "1";
  try {
    await assert.rejects(
      () =>
        tool!.execute("denied", { check: "test" }, undefined, undefined, {
          hasUI: true,
          ui: { confirm: async () => false },
        } as never),
      /approval|approved|confirmation/i,
    );
  } finally {
    if (prior === undefined) delete process.env.PI_GUI_LOCAL_ONLY;
    else process.env.PI_GUI_LOCAL_ONLY = prior;
  }
});

await test("a failing declared check cannot be reported as passed", async () => {
  const { projectVerificationExtension } = await import("../dist/project-verification.js");
  const root = await mkdtemp(join(tmpdir(), "pi-failed-check-"));
  await writeFile(
    join(root, "package.json"),
    JSON.stringify({ scripts: { test: 'node -e "process.exit(7)"' } }),
  );
  let tool: ToolDefinition | undefined;
  await projectVerificationExtension(root)({
    registerTool(value: ToolDefinition) {
      tool = value;
    },
  } as unknown as Parameters<ExtensionFactory>[0]);
  assert.ok(tool);
  const result = await tool.execute(
    "fail",
    { check: "test", timeout: 10 },
    undefined,
    undefined,
    {} as never,
  );
  assert.equal(result.isError, true);
  assert.ok((result.structuredContent as { exit_code: number }).exit_code > 0);
  assert.match(JSON.stringify(result.content), /process.exit\(7\)/);
  assert.doesNotMatch(JSON.stringify(result.content), /Passed/);
  assert.equal(
    (result.details as { verification: { success: boolean } }).verification.success,
    false,
  );
  const verification = (result.details as { verification: { digest: string; exitCode?: number } })
    .verification;
  assert.match(verification.digest, /^[a-f0-9]{16}$/);
  assert.ok((verification.exitCode ?? 0) > 0);
  assert.equal(
    verification.exitCode,
    (result.structuredContent as { exit_code: number }).exit_code,
  );
});

await test("project checks use declared scripts and file assertions inspect actual files", async () => {
  const { planProjectCheck, verifyProjectFiles } = await import("../dist/project-verification.js");
  const root = await mkdtemp(join(tmpdir(), "pi-verify-"));
  await writeFile(
    join(root, "package.json"),
    JSON.stringify({ packageManager: "pnpm@10", scripts: { build: "node build.js" } }),
  );
  assert.equal(await planProjectCheck(root, "build"), "pnpm run build");
  await writeFile(join(root, "pnpm-lock.yaml"), "stale lock");
  await writeFile(
    join(root, "package.json"),
    JSON.stringify({ packageManager: "yarn@4", scripts: { build: "node build.js" } }),
  );
  assert.equal(await planProjectCheck(root, "build"), "yarn run build");
  await assert.rejects(planProjectCheck(root, "test"), /not declared/);
  await writeFile(join(root, "result.txt"), "compiled result");
  assert.deepEqual(await verifyProjectFiles(root, [{ path: "result.txt", contains: "compiled" }]), [
    "result.txt",
  ]);
  await assert.rejects(
    verifyProjectFiles(root, [{ path: "result.txt", contains: "missing" }]),
    /expected text/,
  );
  await assert.rejects(verifyProjectFiles(root, [{ path: "../outside.txt" }]), /workspace/);
  await writeFile(join(root, "empty.txt"), "");
  await assert.rejects(verifyProjectFiles(root, [{ path: "empty.txt" }]), /empty/);
  const rust = join(root, "rust");
  await mkdir(rust);
  await writeFile(join(rust, "Cargo.toml"), "[package]");
  assert.equal(await planProjectCheck(rust, "typecheck"), "cargo check");
});

// Session 01a246f1: the model could not see the check's call ID, invented one, and the
// checklist rejected the evidence. The result must name the ID it can cite.
await test("a successful check names its call ID so checklist evidence is not invented", async () => {
  const { projectVerificationExtension } = await import("../dist/project-verification.js");
  const root = await mkdtemp(join(tmpdir(), "pi-verify-id-"));
  await writeFile(
    join(root, "package.json"),
    JSON.stringify({ scripts: { test: 'node -e "process.exit(0)"' } }),
  );
  await writeFile(join(root, "artifact.txt"), "export {}");
  let tool: ToolDefinition | undefined;
  await projectVerificationExtension(root)({
    registerTool(value: ToolDefinition) {
      tool = value;
    },
  } as unknown as Parameters<ExtensionFactory>[0]);
  assert.ok(tool);

  const files = await tool.execute(
    "call_verify_files_1",
    { check: "files", files: [{ path: "artifact.txt", contains: "export" }] },
    undefined,
    undefined,
    {} as never,
  );
  assert.match(JSON.stringify(files.content), /Check ID: call_verify_files_1/);
  assert.match(
    (files.details as { verification: { digest: string } }).verification.digest,
    /^[a-f0-9]{16}$/,
  );

  const command = await tool.execute(
    "call_verify_test_1",
    { check: "test", timeout: 30 },
    undefined,
    undefined,
    {} as never,
  );
  assert.notEqual(command.isError, true);
  assert.match(JSON.stringify(command.content), /Check ID: call_verify_test_1/);
});

// Session 01a25608: the Unity project was on G: while the workspace was on D:, so the model
// copied files into the workspace just to satisfy project_verify. An open folder is authority.
await test("files in another open workspace are verified directly, not through copies", async () => {
  const { verifyProjectFiles } = await import("../dist/project-verification.js");
  const root = await mkdtemp(join(tmpdir(), "pi-verify-primary-"));
  const other = await mkdtemp(join(tmpdir(), "pi-verify-other-"));
  const manifest = join(other, "manifest.json");
  await writeFile(manifest, JSON.stringify({ dependencies: { "com.unity.cinemachine": "3.1.8" } }));
  await assert.rejects(verifyProjectFiles(root, [{ path: manifest }]), /open workspace/);
  assert.deepEqual(
    await verifyProjectFiles(root, [{ path: manifest, contains: "cinemachine" }], undefined, [
      other,
    ]),
    [manifest],
  );
  // A relative path still resolves against the primary workspace.
  await writeFile(join(root, "result.txt"), "compiled result");
  assert.deepEqual(await verifyProjectFiles(root, [{ path: "result.txt" }], undefined, [other]), [
    "result.txt",
  ]);
});

await test("project checks reuse cached evidence until source or user turn changes", async () => {
  const { projectVerificationExtension } = await import("../dist/project-verification.js");
  const root = await mkdtemp(join(tmpdir(), "pi-verify-cache-"));
  await mkdir(join(root, ".artifacts"));
  await writeFile(
    join(root, "package.json"),
    JSON.stringify({
      scripts: { test: `node -e "require('fs').appendFileSync('.artifacts/runs.txt','x')"` },
    }),
  );
  let tool: ToolDefinition | undefined;
  const hooks = new Map<string, (event: unknown) => unknown>();
  await projectVerificationExtension(root)({
    registerTool(value: ToolDefinition) {
      tool = value;
    },
    on(name: string, handler: (event: unknown) => unknown) {
      hooks.set(name, handler);
    },
  } as unknown as Parameters<ExtensionFactory>[0]);
  assert.ok(tool);
  const run = (id: string) =>
    tool!.execute(id, { check: "test", timeout: 20 }, undefined, undefined, {} as never);
  const runs = async () => {
    try {
      return (await readFile(join(root, ".artifacts/runs.txt"), "utf8")).length;
    } catch {
      return 0;
    }
  };

  const first = await run("cache-1");
  assert.notEqual(first.isError, true);
  assert.equal(
    (first.details as { piGuiVerificationCache?: unknown }).piGuiVerificationCache,
    undefined,
  );
  const second = await run("cache-2");
  assert.equal(await runs(), 1);
  assert.equal(
    (second.details as { piGuiVerificationCache?: { hit?: boolean } }).piGuiVerificationCache?.hit,
    true,
  );
  assert.match(JSON.stringify(second.content), /Check ID: cache-2/);
  assert.match(JSON.stringify(second.content), /Cached verification result/);
  assert.match(JSON.stringify(second.content), /Passed/);

  hooks.get("before_agent_start")?.({ messageType: "user" });
  await run("cache-3");
  assert.equal(await runs(), 2);

  await writeFile(join(root, "source.ts"), "export const value = 1;\n");
  await run("cache-4");
  assert.equal(await runs(), 3);
});

await test("file checks validate JSON format, schema, and byte bounds", async () => {
  const { projectVerificationExtension } = await import("../dist/project-verification.js");
  const root = await mkdtemp(join(tmpdir(), "pi-verify-deliverable-"));
  const report = JSON.stringify({ total: 3, items: ["a", "b"] });
  await writeFile(join(root, "report.json"), report);
  await writeFile(join(root, "broken.json"), '{"total":');
  await writeFile(join(root, "wrong.json"), '{"total":"3","items":["a",1],"extra":true}');
  let tool: ToolDefinition | undefined;
  await projectVerificationExtension(root)({
    registerTool(value: ToolDefinition) {
      tool = value;
    },
  } as unknown as Parameters<ExtensionFactory>[0]);
  assert.ok(tool);
  const run = (files: unknown[]) =>
    tool!.execute("deliverables", { check: "files", files }, undefined, undefined, {} as never);
  const schema = {
    type: "object",
    required: ["total", "items"],
    properties: {
      total: { type: "number", minimum: 0 },
      items: { type: "array", items: { type: "string" }, minItems: 1 },
    },
    additionalProperties: false,
  };

  const valid = await run([{ path: "report.json", format: "json", schema }]);
  assert.notEqual(valid.isError, true);
  assert.match(JSON.stringify(valid.content), /Check ID: deliverables/);

  await assert.rejects(
    run([{ path: "broken.json", format: "json" }]),
    /broken\.json: not valid JSON/,
  );
  await assert.rejects(run([{ path: "wrong.json", schema }]), /expected number, got string/);
  await assert.rejects(run([{ path: "wrong.json", schema }]), /at \/items\/1: expected string/);
  await assert.rejects(run([{ path: "wrong.json", schema }]), /unexpected property "extra"/);
  await assert.rejects(
    run([{ path: "report.json", schema: { type: "object", required: ["total", "missing"] } }]),
    /missing required property "missing"/,
  );
  await assert.rejects(
    run([{ path: "report.json", minBytes: report.length + 1 }]),
    /below minBytes/,
  );
  await assert.rejects(run([{ path: "report.json", maxBytes: 4 }]), /exceeds maxBytes/);
  await assert.rejects(run([{ path: "report.json", format: "yaml" }]), /Unsupported format "yaml"/);
  await assert.rejects(
    run([{ path: "report.json", schema: { type: "object", patternProperties: {} } }]),
    /Unsupported JSON schema keyword "patternProperties"/,
  );
  await assert.rejects(
    run([{ path: "report.json", schema: { type: "unknown" } }]),
    /Invalid JSON schema/,
  );
});

await test("file checks reject extras in exact directories, absent paths, and escapes", async () => {
  const { projectVerificationExtension } = await import("../dist/project-verification.js");
  const root = await mkdtemp(join(tmpdir(), "pi-verify-exact-"));
  await mkdir(join(root, "out", "sub"), { recursive: true });
  await writeFile(join(root, "out", "a.txt"), "first");
  await writeFile(join(root, "out", "b.txt"), "second");
  let tool: ToolDefinition | undefined;
  await projectVerificationExtension(root)({
    registerTool(value: ToolDefinition) {
      tool = value;
    },
  } as unknown as Parameters<ExtensionFactory>[0]);
  assert.ok(tool);
  const run = (input: Record<string, unknown>) =>
    tool!.execute("exact", { check: "files", ...input }, undefined, undefined, {} as never);

  await assert.rejects(
    run({ files: [{ path: "out/a.txt" }], only: ["out"] }),
    /Unexpected file in out: b\.txt/,
  );
  await writeFile(join(root, "out", "sub", "c.txt"), "third");
  await assert.rejects(
    run({ files: [{ path: "out/a.txt" }, { path: "out/b.txt" }], only: ["out"] }),
    /Unexpected file in out: sub\/c\.txt/,
  );
  await assert.rejects(
    run({ files: [{ path: "out/a.txt" }], absent: ["out/b.txt"] }),
    /out\/b\.txt must not exist/,
  );
  await assert.rejects(run({ files: [{ path: "out/a.txt" }], only: [".."] }), /workspace/);
  await assert.rejects(
    run({ files: [{ path: "out/a.txt" }], absent: ["../outside.txt"] }),
    /workspace/,
  );
  await mkdir(join(root, "done"));
  await writeFile(join(root, "done", "keep.txt"), "kept");
  const exact = await run({
    files: [{ path: "done/keep.txt" }],
    absent: ["missing.txt"],
    only: ["done"],
  });
  assert.notEqual(exact.isError, true);
});
