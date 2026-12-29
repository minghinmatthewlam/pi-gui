import assert from "node:assert/strict";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { resolve, join } from "node:path";
import { freemem } from "node:os";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { projectPointersExtension } from "../../../packages/pi-sdk-driver/dist/project-pointers.js";
const base = resolve(".artifacts/tool-performance-2026-12-12/large-contract");
await mkdir(base, { recursive: true });
const root = await mkdtemp(join(base, "workspace-"));
await promisify(execFile)("git", ["init", "--quiet", root], { windowsHide: true });
await mkdir(join(root, "src"));
await mkdir(join(root, "domain"));
for (let i = 0; i < 19999; i++) {
  if (i % 1000 === 0) assert.ok(freemem() > 8 * 1024 ** 3);
  await writeFile(
    join(root, "src", `file-${String(i).padStart(5, "0")}.ts`),
    `export const item${i} = 1;\n`,
  );
}
await writeFile(
  join(root, "domain/цель.ts"),
  "// header\r\nexport const lateCoverageNeedle = true;\r\n",
);
let tool;
await projectPointersExtension(root)({
  registerTool(value) {
    tool = value;
  },
});
const results = [];
for (const params of [
  { query: "lateCoverageNeedle" },
  { query: "lateCoverageNeedle", path: "domain" },
  { query: "ABSENT_MARKER_LARGE" },
]) {
  const start = performance.now();
  const result = await tool.execute("large-contract", params, undefined, undefined, {});
  const output = result.content.flatMap((p) => (p.type === "text" ? [p.text] : [])).join("\n");
  assert.ok(result.details.projectSearch.sourceBytes <= 8 * 1024 * 1024);
  if (params.path) {
    assert.match(output, /цель\.ts:2:/);
    assert.equal(result.details.projectSearch.partial, false);
  } else {
    assert.equal(result.details.projectSearch.partial, true);
    assert.match(output, /Partial index/);
    if (params.query === "ABSENT_MARKER_LARGE") assert.match(output, /does not prove absence/);
  }
  results.push({ params, ms: performance.now() - start, result });
}
await writeFile(
  join(base, "result.json"),
  JSON.stringify(
    {
      root,
      files: 20000,
      results,
      contract:
        "Whole-project partial coverage is explicit; known scoped target must always match. This does not replace failed whole-project known-match benchmark.",
    },
    null,
    2,
  ),
);
console.log(
  JSON.stringify({
    output: join(base, "result.json"),
    results: results.map((r) => ({
      params: r.params,
      ms: r.ms,
      stats: r.result.details.projectSearch,
    })),
  }),
);
