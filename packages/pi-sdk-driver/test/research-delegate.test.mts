import assert from "node:assert/strict";
import test from "node:test";
import type { ExtensionFactory } from "@earendil-works/pi-coding-agent";
import { researchDelegateExtension, researcherToolLimiter } from "../dist/research-delegate.js";

type ResearchTool = {
  execute: (
    callId: string,
    input: unknown,
  ) => Promise<{ content: [{ type: "text"; text: string }] }>;
};

type FlagState = Map<string, boolean | string>;

function makePi(flags: FlagState) {
  const registered: { name: string; flags: string[]; tools: string[] } = {
    name: "extension",
    flags: [],
    tools: [],
  };
  const api = {
    lastTool: undefined as unknown,
    registerFlag(name: string) {
      registered.flags.push(name);
    },
    getFlag(name: string) {
      return flags.get(name);
    },
    registerTool(tool: unknown) {
      registered.tools.push((tool as { name: string }).name);
      api.lastTool = tool;
    },
    on(_name: string, _fn: unknown) {},
    setActiveTools(_names: string[]) {},
  };
  return { api, registered };
}

function fakeRuntime(text: string, promptLog: string[]) {
  return {
    session: {
      prompt: async (promptText: string) => {
        promptLog.push(promptText);
      },
      abort: async () => {},
      sessionManager: {
        getBranch: () => [
          {
            type: "message",
            message: { role: "assistant", content: [{ type: "text", text }] },
          },
        ],
      },
    },
    dispose: async () => {},
  };
}

await test("delegate_research registers flag+tool and returns the researcher's report", async () => {
  const flags: FlagState = new Map([["research-delegate", true]]);
  const { api, registered } = makePi(flags);
  let createCalls = 0;
  const promptLog: string[] = [];
  const extension = researchDelegateExtension({
    root: "D:/tmp/ws",
    createResearcherRuntime: async () => {
      createCalls += 1;
      return fakeRuntime("Findings: the store lives in store.js:12.", promptLog) as never;
    },
  });
  await extension(api as never);
  assert.deepEqual(registered.flags, ["research-delegate"]);
  assert.deepEqual(registered.tools, ["delegate_research"]);
  const tool = (api as unknown as { lastTool?: ResearchTool }).lastTool;
  assert.ok(tool, "tool was not captured");
  const result = await tool.execute("t1", { task: "Where is the task store?" });
  const text = result.content[0]?.text ?? "";
  assert.match(text, /Findings: the store lives in store\.js:12\./);
  assert.equal(createCalls, 1);
  assert.match(promptLog[0] ?? "", /Where is the task store\?/);
});

await test("delegate_research is refused while the flag is off", async () => {
  const { api } = makePi(new Map());
  const extension = researchDelegateExtension({
    root: "D:/tmp/ws",
    createResearcherRuntime: async () => {
      throw new Error("must not create a runtime while disabled");
    },
  });
  await extension(api as never);
  const tool = (api as unknown as { lastTool?: ResearchTool }).lastTool;
  assert.ok(tool);
  await assert.rejects(
    () => tool.execute("t2", { task: "anything" }),
    /delegate_research is disabled/,
  );
});

await test("researcher limiter pins the nested session to read-only tools", async () => {
  const applied: string[][] = [];
  await researcherToolLimiter({
    on(_name: string, fn: unknown) {
      (fn as (event: unknown, ctx: unknown) => void)({}, {});
    },
    setActiveTools(names: string[]) {
      applied.push(names);
    },
    getAllTools: () => [],
  } as unknown as Parameters<ExtensionFactory>[0]);
  assert.deepEqual(applied, [["read", "grep", "find", "ls", "project_pointers"]]);
});

await test("delegate_research refuses to start at the parallel subagent limit", async () => {
  const { api } = makePi(new Map([["research-delegate", true]]));
  let created = 0;
  const extension = researchDelegateExtension({
    root: "D:/tmp/ws",
    acquireSubagentSlot: () => undefined,
    createResearcherRuntime: async () => {
      created += 1;
      throw new Error("must not create a runtime at the limit");
    },
  });
  await extension(api as never);
  const tool = (api as unknown as { lastTool?: ResearchTool }).lastTool;
  assert.ok(tool);
  await assert.rejects(
    () => tool.execute("t-limit", { task: "anything" }),
    /Parallel subagent limit reached/,
  );
  assert.equal(created, 0);
});

await test("research-delegate flag registration matches the snapshot record", async () => {
  const { researchDelegateExtension } = await import("../dist/research-delegate.js");
  const { localSessionFlags } = await import("../dist/session-flags.js");
  const expected = localSessionFlags.find((flag) => flag.name === "research-delegate");
  assert.ok(expected);
  const registered: Array<Record<string, unknown>> = [];
  await researchDelegateExtension({
    root: "D:/tmp",
    createResearcherRuntime: async () => {
      throw new Error("unused in test");
    },
  })({
    registerFlag(name: string, flag: { type: string; default?: boolean; description?: string }) {
      registered.push({
        name,
        type: flag.type,
        default: flag.default,
        description: flag.description,
      });
    },
    registerTool() {},
    on() {},
  } as never);
  assert.deepEqual(registered, [{ ...expected }]);
});
