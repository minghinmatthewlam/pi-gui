import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { Readable } from "node:stream";
import { mkdtemp, mkdir, writeFile, rename, symlink, unlink, access } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import type { ExtensionFactory, ToolDefinition } from "@earendil-works/pi-coding-agent";

async function fixture(files: Record<string, string>) {
  const root = await mkdtemp(join(tmpdir(), "pi-code-search-"));
  for (const [file, text] of Object.entries(files)) {
    await mkdir(join(root, file, ".."), { recursive: true });
    await writeFile(join(root, file), text);
  }
  return root;
}

await test("literal fallback skips a file that cannot be opened and preserves cancellation", async (t) => {
  const { searchProjectLiteral } = await import("../dist/project-search-literal.js");
  const root = await fixture({ "a-broken.ts": "target", "z-readable.ts": "const target = 1;" });
  const original = fs.createReadStream;
  let abort: AbortController | undefined;
  t.mock.method(
    fs,
    "createReadStream",
    (path: Parameters<typeof original>[0], options: Parameters<typeof original>[1]) => {
      if (String(path).endsWith("a-broken.ts"))
        return new Readable({
          read() {
            abort?.abort();
            this.destroy(Object.assign(new Error("UNKNOWN open a-broken.ts"), { code: "UNKNOWN" }));
          },
        });
      return original(path, options);
    },
  );
  syncBuiltinESMExports();
  try {
    const result = await searchProjectLiteral(root, "target");
    assert.equal(result.partial, true);
    assert.ok(result.hits.some((hit) => hit.path === "z-readable.ts"));
    abort = new AbortController();
    await assert.rejects(searchProjectLiteral(root, "target", abort.signal), /abort/i);
  } finally {
    t.mock.restoreAll();
    syncBuiltinESMExports();
  }
});

await test("ranked chunks find Russian inflections, compound identifiers and real line ranges", async () => {
  const { ProjectSearchIndex } = await import("../dist/project-search-index.js");
  const root = await fixture({
    "payments/refund.ts":
      "export function refundOrder(order) {\n  // возврат заказа: платёж возвращается клиенту\n  return gateway.refund(order.paymentId);\n}\n",
    "storage/session.ts":
      "// Persist chat history\nexport function saveSessionTranscript() {\n return saveToDisk();\n}\n",
    "noise.txt": "session generic session generic session\n".repeat(200),
    "late.ts":
      "// unrelated line\n".repeat(180) + "export function rareTargetSymbol() {\n return 42;\n}\n",
  });
  const index = new ProjectSearchIndex(root);
  const words = await index.search("список платежей пользователя");
  assert.equal(words.hits[0]?.path, "payments/refund.ts");
  const compound = await index.search("save session transcript");
  assert.equal(compound.hits[0]?.path, "storage/session.ts");
  const late = await index.search("rareTargetSymbol");
  assert.equal(late.hits[0]?.line, 181);
  assert.match(late.hits[0]?.section ?? "", /rareTargetSymbol/);
  assert.ok(late.hits[0]!.startLine <= 181 && late.hits[0]!.endLine >= 183);
  assert.equal((await index.search("completelyUnrelatedToken")).hits.length, 0);
});

await test("Windows path queries and exact symbols cannot be replaced by prefix matches", async () => {
  const { ProjectSearchIndex } = await import("../dist/project-search-index.js");
  const root = await fixture({
    "src/платёж.ts":
      "export function savePaymentRecord() {\n" +
      " // unrelated detail\n".repeat(65) +
      " return 1;\n}\n",
    "prefix.ts": "export const savePaymentRecordExtra = 2;",
  });
  const index = new ProjectSearchIndex(root);
  const path = await index.search("src\\платёж.ts");
  assert.equal(path.hits[0]?.path, "src/платёж.ts");
  const symbol = await index.search("savePaymentRecord");
  assert.equal(symbol.hits[0]?.path, "src/платёж.ts");
  assert.ok(symbol.hits.every((hit) => hit.path !== "prefix.ts"));
});

await test("index respects nested ignores, excludes common secrets, builds and symlinks", async () => {
  const { ProjectSearchIndex } = await import("../dist/project-search-index.js");
  const outside = await fixture({ "outside.txt": "PRIVATEKEYWORD outside source" });
  const root = await fixture({
    ".gitignore": "ignored/\n",
    "ignored/private.txt": "PRIVATEKEYWORD ignored",
    "src/.gitignore": "private.txt\n",
    "src/private.txt": "PRIVATEKEYWORD nested ignore",
    ".env": "PRIVATEKEYWORD=secret",
    "credentials.json": '{"PRIVATEKEYWORD":"secret"}',
    "dist/generated.js": "PRIVATEKEYWORD generated",
    "src/safe.ts": "export const visibleSymbol = 1;",
  });
  await symlink(
    outside,
    join(root, "outside-link"),
    process.platform === "win32" ? "junction" : "dir",
  );
  const index = new ProjectSearchIndex(root);
  assert.equal((await index.search("PRIVATEKEYWORD")).hits.length, 0);
  assert.equal((await index.search("visibleSymbol")).hits[0]?.path, "src/safe.ts");
});

await test("incremental refresh reuses files and removes renamed or newly ignored paths", async () => {
  const { ProjectSearchIndex } = await import("../dist/project-search-index.js");
  const root = await fixture({
    "source.ts": "export const oldSymbol = 1;",
    "keep.ts": "export const keepSymbol = 1;",
  });
  const index = new ProjectSearchIndex(root);
  await index.search("oldSymbol");
  const unchanged = await index.search("oldSymbol");
  assert.equal(unchanged.stats.updatedFiles, 0);
  assert.equal(unchanged.stats.bytesRead, 0);
  assert.equal(unchanged.stats.reusedFiles, 2);
  await writeFile(join(root, "source.ts"), "export const newSymbol = 2;");
  const changed = await index.search("oldSymbol");
  assert.equal(changed.hits.length, 0);
  assert.equal(changed.stats.updatedFiles, 1);
  assert.equal(changed.stats.reusedFiles, 1);
  const forced = await index.search("newSymbol", { force: true });
  assert.equal(forced.stats.updatedFiles, 2);
  assert.ok(forced.stats.generation > changed.stats.generation);
  const edited = await index.search("newSymbol");
  assert.equal(edited.hits[0]?.path, "source.ts");
  await rename(join(root, "source.ts"), join(root, "renamed.ts"));
  const moved = await index.search("newSymbol");
  assert.equal(moved.hits[0]?.path, "renamed.ts");
  assert.equal(moved.stats.removedFiles, 1);
  await writeFile(join(root, ".gitignore"), "renamed.ts\n");
  assert.equal((await index.search("newSymbol")).hits.length, 0);
  await unlink(join(root, "keep.ts"));
  assert.equal((await index.search("keepSymbol")).hits.length, 0);
});

await test("cancelling a queued search does not wait for another session's index update", async () => {
  const { ProjectSearchIndex } = await import("../dist/project-search-index.js");
  const root = await fixture({ "source.ts": "export const queuedSearchSymbol = 1;" });
  const index = new ProjectSearchIndex(root, { persist: false });
  let firstDone = false;
  const first = index.search("queuedSearchSymbol").then((result) => {
    firstDone = true;
    return result;
  });
  const controller = new AbortController();
  const queued = index.search("queuedSearchSymbol", { signal: controller.signal });
  controller.abort();
  await assert.rejects(queued, /abort/i);
  assert.equal(firstDone, false);
  assert.equal((await first).hits[0]?.path, "source.ts");
});

await test("search covers late files, diversifies results and keeps Cyrillic output within budget", async () => {
  const { ProjectSearchIndex } = await import("../dist/project-search-index.js");
  const { renderSearchHits } = await import("../dist/project-search-ranking.js");
  const files: Record<string, string> = Object.fromEntries(
    Array.from({ length: 70 }, (_, i) => [
      `a${i}.ts`,
      "// target session value\nexport const genericValue = 1;",
    ]),
  );
  files["z-final.ts"] = "export function targetSessionValue() {\n return 1;\n}\n";
  files["russian.md"] = "# Платежи\nПроверка обработки платежей для пользователя.\n".repeat(80);
  const root = await fixture(files);
  const index = new ProjectSearchIndex(root);
  assert.equal((await index.search("targetSessionValue")).hits[0]?.path, "z-final.ts");
  const broad = await index.search("session value");
  assert.equal(new Set(broad.hits.map((hit) => hit.path)).size, broad.hits.length);
  const ru = await index.search("платежи пользователя", { detailed: true });
  const rendered = renderSearchHits(ru.hits, true, 64);
  assert.ok(Buffer.byteLength(rendered.join("\n")) <= 64 * 3);
});

await test("index refuses external cache links and reports byte/chunk limits", async () => {
  const { ProjectSearchIndex } = await import("../dist/project-search-index.js");
  const root = await fixture({
    "source.ts":
      "export function firstSymbol() { return 1; }\nexport function secondSymbol() { return 2; }\n",
  });
  const outside = await fixture({ "keep.txt": "unrelated" });
  await symlink(outside, join(root, ".pi"), process.platform === "win32" ? "junction" : "dir");
  const result = await new ProjectSearchIndex(root).search("firstSymbol");
  assert.equal(result.hits[0]?.path, "source.ts");
  assert.equal(result.stats.cacheStored, false);
  await assert.rejects(access(join(outside, "cache/project-search-v1.json")));
  const bytes = await new ProjectSearchIndex(root, { maxBytes: 20, persist: false }).search(
    "firstSymbol",
  );
  assert.equal(bytes.stats.partial, true);
  assert.equal(bytes.stats.sourceBytes, 0);
  const chunks = await new ProjectSearchIndex(root, { maxChunks: 1, persist: false }).search(
    "firstSymbol",
  );
  assert.equal(chunks.stats.partial, true);
  assert.equal(chunks.stats.chunks, 0);
});

await test("cache reopen, corrupt cache, concurrent searches and index limits are explicit", async () => {
  const { ProjectSearchIndex } = await import("../dist/project-search-index.js");
  const root = await fixture({
    "a.ts": "export const alphaSymbol = 1;",
    "b.ts": "export const betaSymbol = 1;",
  });
  const first = new ProjectSearchIndex(root);
  await first.search("alphaSymbol");
  const reopened = new ProjectSearchIndex(root);
  const restored = await reopened.search("alphaSymbol");
  assert.equal(restored.stats.updatedFiles, 0);
  assert.equal(restored.stats.cache, "disk");
  await writeFile(join(root, ".pi/cache/project-search-v1.json"), "broken json");
  const fresh = new ProjectSearchIndex(root);
  const [a, b] = await Promise.all([fresh.search("alphaSymbol"), fresh.search("betaSymbol")]);
  assert.equal(a.hits[0]?.path, "a.ts");
  assert.equal(b.hits[0]?.path, "b.ts");
  const limited = await new ProjectSearchIndex(root, { maxFiles: 1, persist: false }).search(
    "betaSymbol",
  );
  assert.equal(limited.stats.partial, true);
  assert.equal(limited.stats.files, 1);
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(fresh.search("alphaSymbol", { signal: controller.signal }), /abort/i);
});

await test("search tool exposes coverage, rejects external scopes and bounds its complete response", async () => {
  const { projectPointersExtension } = await import("../dist/project-pointers.js");
  const root = await fixture({
    "src/source.ts": "export function uniqueSearchTarget() {\n return 42;\n}\n",
    "large.txt": "large ".repeat(40000),
  });
  let tool: ToolDefinition | undefined;
  await projectPointersExtension(root)({
    registerTool(value: ToolDefinition) {
      tool = value;
    },
  } as unknown as Parameters<ExtensionFactory>[0]);
  assert.ok(tool);
  const response = await tool.execute(
    "test",
    { query: "uniqueSearchTarget", budget_tokens: 64 },
    undefined,
    undefined,
    {} as never,
  );
  const text = response.content
    .flatMap((part) => (part.type === "text" ? [part.text] : []))
    .join("\n");
  assert.match(text, /Partial index/);
  assert.ok(Buffer.byteLength(text) <= 64 * 3);
  const scoped = await tool.execute(
    "scope",
    { query: "uniqueSearchTarget", path: "src" },
    undefined,
    undefined,
    {} as never,
  );
  assert.match(JSON.stringify(scoped.content), /source.ts:1:/);
  const status = await tool.execute(
    "status",
    { action: "status" },
    undefined,
    undefined,
    {} as never,
  );
  assert.match(JSON.stringify(status.content), /Coverage: partial/);
  await assert.rejects(
    tool.execute("outside", { query: "test", path: ".." }, undefined, undefined, {} as never),
    /workspace/,
  );
});

await test("search finds a literal beyond the per-file index cap without leaking ignored secrets", async () => {
  const { projectPointersExtension } = await import("../dist/project-pointers.js");
  const root = await fixture({
    "large.ts": "// filler\n".repeat(24000) + "export const beyondIndexTarget = 42;\n",
    ".env": "beyondIndexTarget=secret",
  });
  let tool: ToolDefinition | undefined;
  await projectPointersExtension(root)({
    registerTool(value: ToolDefinition) {
      tool = value;
    },
  } as never);
  const response = await tool!.execute(
    "fallback",
    { query: "beyondIndexTarget" },
    undefined,
    undefined,
    {} as never,
  );
  assert.match(JSON.stringify(response.content), /large.ts:24001/);
  assert.doesNotMatch(JSON.stringify(response.content), /secret/);
  assert.equal(
    (response.details as { projectSearch: { fallback: boolean } }).projectSearch.fallback,
    true,
  );
});

await test("project file listing skips build output directories but keeps same-named files", async () => {
  const { searchableProjectFile } = await import("../dist/project-search-files.js");
  assert.equal(searchableProjectFile("obj/Project.g.cs"), false);
  assert.equal(searchableProjectFile("bin/Debug/app.config"), false);
  assert.equal(searchableProjectFile("src/objection.ts"), true);
  assert.equal(searchableProjectFile("src/main/objs.ts"), true);
});
