import assert from "node:assert/strict";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { resolve, join } from "node:path";
import test from "node:test";
import { createFindToolDefinition } from "@earendil-works/pi-coding-agent";

await test("find returns the same Unicode file for basename and workspace-relative glob paths", async () => {
  const parent = resolve(".artifacts/tool-performance-2026-12-12/find-fixtures");
  await mkdir(parent, { recursive: true });
  const root = await mkdtemp(join(parent, "glob-"));
  await mkdir(join(root, ".git"));
  await mkdir(join(root, "src"));
  await writeFile(join(root, "src", "цель.ts"), "export const value = 1;\n");
  const find = createFindToolDefinition(root);
  for (const pattern of ["цель.ts", "**/цель.ts", "src/цель.ts", "src/*.ts"]) {
    const result = await find.execute("find-probe", { pattern }, undefined, undefined, {
      cwd: root,
    } as never);
    const text = result.content
      .flatMap((part) => (part.type === "text" ? [part.text] : []))
      .join("\n");
    assert.equal(text.trim(), "src/цель.ts", pattern);
  }
});
