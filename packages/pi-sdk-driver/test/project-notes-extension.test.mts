import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { projectNotesExtension } from "../dist/project-notes-extension.js";

type Handler = (event: unknown, ctx: unknown) => unknown;

async function referenceFor(
  root: string,
  baseUrl: string,
  isEgressBlocked?: () => boolean,
): Promise<string | undefined> {
  const handlers = new Map<string, Handler[]>();
  const on = (name: string, handler: Handler) => {
    const list = handlers.get(name) ?? [];
    list.push(handler);
    handlers.set(name, list);
  };
  await projectNotesExtension(
    root,
    undefined,
    isEgressBlocked,
  )({
    on,
    registerTool() {},
    getFlag: () => undefined,
    getAllTools: () => [],
  } as never);
  const ctx = {
    model: { baseUrl },
    sessionManager: { getSessionId: () => "test-session", getBranch: () => [] },
    ui: { notify() {} },
  };
  for (const handler of handlers.get("before_agent_start") ?? [])
    await handler({ messageType: "user", prompt: "needle probe" }, ctx);
  const messages = [{ role: "user", content: [{ type: "text", text: "needle probe" }] }];
  for (const handler of handlers.get("context") ?? []) {
    const result = (await handler({ messages }, ctx)) as
      { messages?: Array<{ content?: unknown }> } | undefined;
    const text = JSON.stringify(result?.messages?.at(-1)?.content ?? "");
    if (text.includes("Project reference data")) return text;
  }
  return undefined;
}

function workspaceWithNote(): string {
  const root = mkdtempSync(join(tmpdir(), "pi-notes-inject-"));
  mkdirSync(join(root, ".pi"), { recursive: true });
  writeFileSync(
    join(root, ".pi", "project-notes.json"),
    JSON.stringify({
      version: 1,
      notes: [
        {
          id: "needle-note",
          text: "needle probe: the cache lives here",
          tags: ["probe"],
          checkedAt: "2026-12-13T10:00:00.000Z",
          source: { kind: "user", id: "user", excerpt: "user" },
        },
      ],
    }),
  );
  return root;
}

await test("project notes are injected for cloud models by default", async () => {
  const root = workspaceWithNote();
  try {
    const reference = await referenceFor(root, "https://provider.example/v1");
    assert.match(reference ?? "", /needle probe/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

await test("no-egress blocks project notes for cloud but not for loopback", async () => {
  const root = workspaceWithNote();
  process.env.PI_GUI_NO_EGRESS = "1";
  try {
    assert.equal(await referenceFor(root, "https://provider.example/v1"), undefined);
    assert.match((await referenceFor(root, "http://127.0.0.1:47831/v1")) ?? "", /needle probe/);
  } finally {
    delete process.env.PI_GUI_NO_EGRESS;
    rmSync(root, { recursive: true, force: true });
  }
});

await test("an app-level no-egress switch blocks cloud injection", async () => {
  const root = workspaceWithNote();
  try {
    assert.equal(await referenceFor(root, "https://provider.example/v1", () => true), undefined);
    assert.match(
      (await referenceFor(root, "http://127.0.0.1:47831/v1", () => true)) ?? "",
      /needle probe/,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
