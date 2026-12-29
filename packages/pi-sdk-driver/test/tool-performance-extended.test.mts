import assert from "node:assert/strict";
import test from "node:test";
import { mkdir, mkdtemp, writeFile, readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import {
  createFindToolDefinition,
  createGrepToolDefinition,
  type ToolDefinition,
} from "@earendil-works/pi-coding-agent";
import { ProjectSearchIndex } from "../dist/project-search-index.js";
import { projectPointersExtension } from "../dist/project-pointers.js";
const exec = promisify(execFile);
const base = resolve(".artifacts/tool-performance-2026-12-12/extended-fixtures");
async function fixture() {
  await mkdir(base, { recursive: true });
  const root = await mkdtemp(join(base, "case-"));
  await exec("git", ["init", "--quiet", root], { windowsHide: true });
  return root;
}
async function pointers(root: string) {
  let tool: ToolDefinition | undefined;
  await projectPointersExtension(root)({
    registerTool(value: ToolDefinition) {
      tool = value;
    },
  } as never);
  return tool!;
}
const text = (result: Awaited<ReturnType<ToolDefinition["execute"]>>) =>
  result.content.flatMap((p) => (p.type === "text" ? [p.text] : [])).join("\n");
const call = (tool: ToolDefinition, params: unknown) =>
  tool.execute("extended", params as never, undefined, undefined, {} as never);
await test("byte-limited index recovers a known late match, reports coverage, and reopens its disk cache", async () => {
  const root = await fixture();
  for (let i = 0; i < 60; i++)
    await writeFile(
      join(root, `a-${String(i).padStart(2, "0")}.ts`),
      "// ordinary padding\n".repeat(8000),
    );
  await mkdir(join(root, "domain"));
  await writeFile(
    join(root, "domain/цель.ts"),
    "// header\r\nexport const byteCapNeedle = true;\r\n",
  );
  const tool = await pointers(root);
  const result = await call(tool, { query: "byteCapNeedle" });
  const stats = result.details as {
    projectSearch: {
      partial: boolean;
      sourceBytes: number;
      matches: number;
      cache: string;
      updatedFiles: number;
    };
  };
  assert.equal(stats.projectSearch.partial, true);
  assert.ok(stats.projectSearch.sourceBytes <= 8 * 1024 * 1024);
  assert.match(text(result), /domain\/цель\.ts:2:/);
  assert.match(text(result), /Partial index/);
  const scoped = await call(tool, { query: "byteCapNeedle", path: "domain" });
  assert.match(text(scoped), /цель\.ts:2:/);
  const reopened = await new ProjectSearchIndex(root).search("byteCapNeedle");
  assert.equal(reopened.stats.cache, "disk");
  assert.equal(reopened.stats.updatedFiles, 0);
  const reindex = await call(tool, { action: "reindex" });
  assert.match(text(reindex), /Coverage: partial/);
  await writeFile(join(root, ".pi/cache/project-search-v1.json"), "invalid cache");
  const recovered = await new ProjectSearchIndex(root).search("byteCapNeedle");
  assert.notEqual(recovered.stats.cache, "disk");
  assert.equal(recovered.stats.partial, true);
  await writeFile(
    join(root, "evidence.json"),
    JSON.stringify({ result, scoped, reopened, reindex }),
  );
});
await test("registered grep and find preserve Unicode paths, literal/regex scope, ignores and bounded output", async () => {
  const root = await fixture();
  await mkdir(join(root, "src"));
  await mkdir(join(root, "other"));
  await writeFile(join(root, ".gitignore"), "hidden/\n");
  await mkdir(join(root, "hidden"));
  await writeFile(join(root, "hidden/secret.ts"), "uniqueScopeNeedle\n");
  await writeFile(join(root, "src/цель.ts"), "header\r\nuniqueScopeNeedle a.b\r\n");
  await writeFile(join(root, "other/out.ts"), "uniqueScopeNeedle axb\n");
  await writeFile(join(root, "src/binary.dat"), Buffer.from("\0binaryOnlyNeedle\n"));
  await writeFile(join(root, "src/long.ts"), "x".repeat(30000) + "longLineNeedle\n");
  const grep = createGrepToolDefinition(root),
    find = createFindToolDefinition(root);
  const literal = await call(grep, { pattern: "a.b", literal: true, path: "src" });
  assert.match(text(literal), /цель\.ts:2:/);
  assert.doesNotMatch(text(literal), /other|hidden/);
  const regex = await call(grep, { pattern: "a.b", glob: "**/*.ts" });
  assert.match(text(regex), /out\.ts:1:/);
  assert.doesNotMatch(text(regex), /hidden/);
  const absent = await call(grep, { pattern: "ABSENT_NEEDLE", literal: true });
  assert.match(text(absent), /No matches/);
  const long = await call(grep, { pattern: "longLineNeedle", literal: true });
  assert.ok(Buffer.byteLength(text(long)) < 60 * 1024);
  assert.match(text(long), /long\.ts:1:/);
  assert.equal(
    text(await call(find, { pattern: "**/цель.ts" }))
      .trim()
      .replaceAll("\\", "/"),
    "src/цель.ts",
  );
  assert.match(text(await call(find, { pattern: "ABSENT_FILE" })), /No files/);
  const limitedFind = await call(find, { pattern: "**/*.ts", limit: 2 });
  assert.match(text(limitedFind), /2 results limit reached/);
  const limitedGrep = await call(grep, { pattern: "uniqueScopeNeedle", limit: 1 });
  assert.match(text(limitedGrep), /limit reached/);
  const other = await fixture();
  await writeFile(join(other, "separate.ts"), "export const otherWorkspaceNeedle = 1;\n");
  const tools = await Promise.all([pointers(root), pointers(other)]);
  const [a, b] = await Promise.all([
    call(tools[0]!, { query: "uniqueScopeNeedle" }),
    call(tools[1]!, { query: "otherWorkspaceNeedle" }),
  ]);
  assert.match(text(a), /цель\.ts/);
  assert.doesNotMatch(text(a), /separate\.ts/);
  assert.match(text(b), /separate\.ts/);
  assert.doesNotMatch(text(b), /цель\.ts/);
  await writeFile(
    join(root, "evidence.json"),
    JSON.stringify({ literal, regex, absent, long, a, b }),
  );
});
