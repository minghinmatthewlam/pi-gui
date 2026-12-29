import assert from "node:assert/strict";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { ExtensionFactory } from "@earendil-works/pi-coding-agent";
import { projectDocsExtension } from "../dist/project-docs.js";

type DocsTool = {
  execute: (
    callId: string,
    input: unknown,
  ) => Promise<{ content: [{ type: "text"; text: string }] }>;
};

async function makeTool(workspace: string): Promise<DocsTool> {
  let tool: DocsTool | undefined;
  await projectDocsExtension(workspace)({
    registerTool(registered: unknown) {
      tool = registered as DocsTool;
    },
  } as unknown as Parameters<ExtensionFactory>[0]);
  if (!tool) throw new Error("project_docs tool was not registered");
  return tool;
}

async function makeFixture(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "pi-docs-"));
  const pkg = join(root, "node_modules", "@scope", "widget");
  await mkdir(pkg, { recursive: true });
  await writeFile(
    join(pkg, "package.json"),
    JSON.stringify({ name: "@scope/widget", version: "3.14.1" }),
    "utf8",
  );
  await writeFile(
    join(pkg, "README.md"),
    "# Widget\n\nRenders a widget. API stable since 3.x.\n",
    "utf8",
  );
  await mkdir(join(pkg, "dist"), { recursive: true });
  await writeFile(
    join(pkg, "dist", "index.d.ts"),
    "export declare class Widget {\n  render(target: string): void;\n}\nexport declare function mountWidget(el: string): Widget;\n",
    "utf8",
  );
  return root;
}

await test("project_docs reads the installed version, README head and symbol locations", async () => {
  const root = await makeFixture();
  const tool = await makeTool(root);
  const result = await tool.execute("t1", { package: "@scope/widget", symbol: "mountWidget" });
  const text = result.content[0]?.text ?? "";
  assert.match(text, /@scope\/widget@3\.14\.1/);
  assert.match(text, /Renders a widget/);
  assert.match(text, /dist\/index\.d\.ts:4:.*mountWidget/);
  assert.match(text, /Symbol mountWidget/);
});

await test("project_docs reports absence and rejects malformed names", async () => {
  const root = await makeFixture();
  const tool = await makeTool(root);
  const missing = await tool.execute("t2", { package: "not-installed-pkg" });
  assert.match(missing.content[0]?.text ?? "", /not installed/);
  await assert.rejects(
    () => tool.execute("t3", { package: "../escape" }),
    /package must be a package name/,
  );
  await assert.rejects(() => tool.execute("t4", {}), /package must be a package name/);
});

await test("project_docs walks up from a nested workspace folder", async () => {
  const root = await makeFixture();
  const nested = join(root, "packages", "app");
  await mkdir(nested, { recursive: true });
  const tool = await makeTool(nested);
  const result = await tool.execute("t5", { package: "@scope/widget" });
  assert.match(result.content[0]?.text ?? "", /@scope\/widget@3\.14\.1/);
});
