import nodeTest from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentSessionRuntime } from "@earendil-works/pi-coding-agent";
import { createAssistantMessageEventStream, type AssistantMessage } from "@earendil-works/pi-ai";
import { PiSdkDriver } from "../dist/pi-sdk-driver.js";
import {
  estimateCatalogTokens,
  GENERAL_SKILL_SET_ID,
  SkillCustomizationStore,
} from "../dist/skill-customization.js";
import { assignDeferredSkillToolNames, createDeferredSkillTool } from "../dist/skill-tools.js";
import { selectDeferredToolPreload } from "../dist/tool-search-preload.js";
import { createAgentSessionRuntimeWithNpmFallback } from "../dist/npm-package-fallback.js";

type StreamFunction = AgentSessionRuntime["session"]["agent"]["streamFunction"];

function assistantMessage(
  model: Parameters<StreamFunction>[0],
  content: AssistantMessage["content"],
  stopReason: AssistantMessage["stopReason"],
): AssistantMessage {
  return {
    role: "assistant",
    content,
    api: model.api,
    provider: model.provider,
    model: model.id,
    usage: {
      input: 1,
      output: 1,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 2,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    stopReason,
    timestamp: Date.now(),
  };
}

type TestBody = (context: nodeTest.TestContext) => void | Promise<void>;

/** Registers a test without top-level await, which deadlocks under no test isolation. */
function test(name: string, body: TestBody): void;
function test(name: string, options: nodeTest.TestOptions, body: TestBody): void;
function test(
  name: string,
  optionsOrBody: nodeTest.TestOptions | TestBody,
  maybeBody?: TestBody,
): void {
  const promise =
    typeof optionsOrBody === "function"
      ? nodeTest(name, optionsOrBody)
      : nodeTest(name, optionsOrBody, maybeBody ?? (() => undefined));
  promise.catch((error: unknown) => {
    console.error(error);
    process.exitCode = 1;
  });
}

test("skill sets and exposures persist, validate and resolve in a deterministic order", async () => {
  const root = await mkdtemp(join(tmpdir(), "pi-gui-skill-store-"));
  const file = join(root, "skills-state.json");
  const store = new SkillCustomizationStore(file);
  assert.equal(store.sets().length, 1);
  assert.equal(store.sets()[0]?.id, GENERAL_SKILL_SET_ID);
  assert.equal(store.sets()[0]?.builtin, true);

  const skillPath = join(root, "skill", "SKILL.md");
  assert.equal(store.effectiveExposure(skillPath).exposure, "catalog");
  assert.equal(store.effectiveExposure(skillPath, true).exposure, "off");

  const unity = await store.createSet("Unity", "deferred");
  await assert.rejects(() => store.createSet(" unity ", "catalog"), /already exists/);
  await assert.rejects(() => store.createSet("", "catalog"), /required/);
  assert.deepEqual(
    store.sets().map((set) => [set.id, set.name, set.mode, set.builtin === true]),
    [
      [GENERAL_SKILL_SET_ID, "General", "catalog", true],
      [unity, "Unity", "deferred", false],
    ],
  );

  await store.setMembership(skillPath, unity);
  let effective = store.effectiveExposure(skillPath);
  assert.equal(effective.exposure, "deferred");
  assert.equal(effective.setId, unity);
  assert.equal(effective.exposureOverride, undefined);

  await store.setExposure(skillPath, "off");
  effective = store.effectiveExposure(skillPath);
  assert.equal(effective.exposure, "off");
  assert.equal(effective.exposureOverride, "off");

  await store.updateSet(unity, { mode: "catalog", name: "Game" });
  effective = store.effectiveExposure(skillPath);
  assert.equal(effective.exposure, "off", "an explicit skill override wins over the set mode");
  assert.equal(effective.setMode, "catalog");

  await store.setExposure(skillPath, null);
  assert.equal(store.effectiveExposure(skillPath).exposure, "catalog");

  // Concurrent mutations are serialized against the latest state instead of overwriting each other.
  const secondSkillPath = join(root, "skill-two", "SKILL.md");
  const thirdSkillPath = join(root, "skill-three", "SKILL.md");
  await Promise.all([
    store.setMembership(secondSkillPath, unity),
    store.setExposure(thirdSkillPath, "off"),
    store.setMembership(thirdSkillPath, unity),
  ]);
  assert.equal(store.effectiveExposure(secondSkillPath).setId, unity);
  assert.equal(store.effectiveExposure(secondSkillPath).exposure, "catalog");
  assert.equal(store.effectiveExposure(thirdSkillPath).setId, unity);
  assert.equal(store.effectiveExposure(thirdSkillPath).exposure, "off");
  await Promise.all([
    store.setMembership(secondSkillPath, GENERAL_SKILL_SET_ID),
    store.setExposure(thirdSkillPath, null),
    store.setMembership(thirdSkillPath, GENERAL_SKILL_SET_ID),
  ]);

  await assert.rejects(
    () => store.updateSet(GENERAL_SKILL_SET_ID, { name: "Base" }),
    /cannot be renamed/,
  );
  await assert.rejects(() => store.deleteSet(GENERAL_SKILL_SET_ID), /cannot be deleted/);

  const reloaded = new SkillCustomizationStore(file);
  assert.equal(reloaded.effectiveExposure(skillPath).setId, unity);
  assert.equal(reloaded.effectiveExposure(skillPath).setMode, "catalog");

  await reloaded.setExposure(skillPath, "deferred");
  await reloaded.deleteSet(unity);
  const afterDelete = reloaded.effectiveExposure(skillPath);
  assert.equal(afterDelete.setId, GENERAL_SKILL_SET_ID);
  assert.equal(afterDelete.exposure, "deferred", "deleting a set keeps an explicit skill override");
  const raw = JSON.parse(await readFile(file, "utf8")) as {
    sets: { id: string }[];
    assignments: Record<string, { set?: string; exposure?: string }>;
  };
  assert.equal(
    raw.sets.some((set) => set.id === unity),
    false,
  );
  assert.deepEqual(Object.values(raw.assignments)[0], { exposure: "deferred" });

  const estimate = estimateCatalogTokens({
    name: "Unity",
    description: "Build and debug Unity scenes.",
    filePath: skillPath,
  });
  assert.ok(estimate > 20);
  assert.equal(
    estimate,
    estimateCatalogTokens({
      name: "Unity",
      description: "Build and debug Unity scenes.",
      filePath: skillPath,
    }),
  );
});

test("deferred skill tools have stable names, short result lines and expose SKILL.md content", async () => {
  const root = await mkdtemp(join(tmpdir(), "pi-gui-skill-tool-"));
  const skillFile = join(root, "SKILL.md");
  await writeFile(
    skillFile,
    `---\nname: Unity Helper\ndescription: Build scenes and scripts in Unity.\n---\n\n# Unity Helper\n\nUse the scene workflow.\n`,
    "utf8",
  );
  const names = assignDeferredSkillToolNames([
    {
      name: "Unity Helper",
      description: "d1",
      filePath: join(root, "b", "SKILL.md"),
      baseDir: join(root, "b"),
    },
    {
      name: "unity-helper",
      description: "d2",
      filePath: join(root, "a", "SKILL.md"),
      baseDir: join(root, "a"),
    },
    {
      name: "Спрайты",
      description: "d3",
      filePath: join(root, "c", "SKILL.md"),
      baseDir: join(root, "c"),
    },
  ]);
  assert.equal(names[0]?.toolName, "skill_unity_helper");
  assert.equal(names[1]?.toolName, "skill_unity_helper_2");
  assert.match(names[2]?.toolName ?? "", /^skill_[0-9a-f]{8}$/);

  const tool = createDeferredSkillTool({
    toolName: "skill_unity_helper",
    name: "Unity Helper",
    description: "Build scenes and scripts in Unity.",
    filePath: skillFile,
    baseDir: root,
  });
  assert.equal(tool.exposure, "deferred");
  assert.equal(tool.defaultActive, false);
  assert.match(
    tool.description.split("\n")[0] ?? "",
    /^Loads the "Unity Helper" skill instructions\.$/,
  );
  assert.match(tool.description, /Build scenes and scripts in Unity/);
  const result = await tool.execute(
    "call-1",
    { arguments: "inspect the scene" },
    undefined,
    undefined,
    {} as never,
  );
  const text = result.content.map((part) => ("text" in part ? part.text : "")).join("\n");
  assert.match(text, /<skill name="Unity Helper" location=".*SKILL.md">/);
  assert.match(text, /References are relative to /);
  assert.match(text, /# Unity Helper/);
  assert.match(text, /Use the scene workflow\./);
  assert.doesNotMatch(text, /^---/);
  assert.match(text, /inspect the scene/);
  assert.deepEqual(result.details, { skill: "Unity Helper", filePath: skillFile });

  const tools = [
    { name: "skill_unity_helper", exposure: "deferred", description: "d", parameters: {} },
    { name: "code", exposure: "deferred", description: "d", parameters: {} },
  ] as const;
  assert.deepEqual(
    selectDeferredToolPreload(tools, [], 8192, 100),
    ["code"],
    "deferred skills are not silently preloaded back into every request",
  );
});

test(
  "a deferred skill is found with tool_search and its instructions load for loopback and cloud models",
  { timeout: 20_000 },
  async (t) => {
    const root = await mkdtemp(join(tmpdir(), "pi-gui-skill-search-"));
    const agentDir = join(root, "agent");
    const workspacePath = join(root, "workspace");
    const skillDir = join(workspacePath, ".agents", "skills", "unity-helper");
    await mkdir(join(agentDir, "skills"), { recursive: true });
    await mkdir(skillDir, { recursive: true });
    await writeFile(join(agentDir, "auth.json"), "{}");
    await writeFile(join(agentDir, "settings.json"), JSON.stringify({ packages: [] }));
    const skillFile = join(skillDir, "SKILL.md");
    await writeFile(
      skillFile,
      `---\nname: unity-helper\ndescription: Build Unity scenes and editor scripts.\n---\n\n# Unity Helper\n\nUse the scene workflow to build the scene.\n`,
      "utf8",
    );
    await writeFile(
      join(agentDir, "models.json"),
      JSON.stringify({
        providers: {
          "local-search": {
            baseUrl: "http://127.0.0.1:9/never-contact",
            apiKey: "LOCAL_TEST_KEY",
            api: "openai-completions",
            models: [{ id: "scripted", input: ["text"], contextWindow: 128000, maxTokens: 4096 }],
          },
          "cloud-search": {
            baseUrl: "https://api.example.invalid/v1",
            apiKey: "CLOUD_TEST_KEY",
            api: "openai-completions",
            models: [{ id: "scripted", input: ["text"], contextWindow: 128000, maxTokens: 4096 }],
          },
        },
      }),
    );
    const previousAgentDir = process.env.PI_CODING_AGENT_DIR;
    process.env.PI_CODING_AGENT_DIR = agentDir;
    t.after(() => {
      if (previousAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
      else process.env.PI_CODING_AGENT_DIR = previousAgentDir;
    });

    const driver = new PiSdkDriver({
      agentDir,
      catalogFilePath: join(agentDir, "catalogs.json"),
      skillCustomizationPath: join(agentDir, "skills-state.json"),
    });
    const workspace = { workspaceId: "skill-search-workspace", path: workspacePath };
    await driver.runtimeSupervisor.setSkillExposure(workspace, skillFile, "deferred");

    for (const provider of ["local-search", "cloud-search"] as const) {
      let runtime!: AgentSessionRuntime;
      const seenTools: string[][] = [];
      const seenResults: string[] = [];
      let call = 0;
      const streamFunction: StreamFunction = (model, context) => {
        call += 1;
        const stream = createAssistantMessageEventStream();
        seenTools.push(runtime.session.getActiveToolNames());
        if (call === 1) {
          const message = assistantMessage(
            model,
            [
              {
                type: "toolCall",
                id: "search-skill",
                name: "tool_search",
                arguments: { query: "unity-helper", limit: 1 },
              },
            ],
            "toolUse",
          );
          stream.push({ type: "start", partial: { ...message, content: [] } });
          stream.push({ type: "done", reason: "toolUse", message });
          return stream;
        }
        if (call === 2) {
          const message = assistantMessage(
            model,
            [
              {
                type: "toolCall",
                id: "load-skill",
                name: "skill_unity_helper",
                arguments: { arguments: "build the village scene" },
              },
            ],
            "toolUse",
          );
          stream.push({ type: "start", partial: { ...message, content: [] } });
          stream.push({ type: "done", reason: "toolUse", message });
          return stream;
        }
        const last = context.messages.at(-1);
        if (last?.role === "toolResult") {
          seenResults.push(
            last.content.map((part) => (part.type === "text" ? part.text : "")).join("\n"),
          );
        }
        const message = assistantMessage(model, [{ type: "text", text: "DONE" }], "stop");
        stream.push({ type: "start", partial: { ...message, content: [] } });
        stream.push({ type: "done", reason: "stop", message });
        return stream;
      };
      const driverWithScript = new PiSdkDriver({
        agentDir,
        catalogFilePath: join(agentDir, `catalogs-${provider}.json`),
        skillCustomizationPath: join(agentDir, "skills-state.json"),
        createAgentSessionRuntimeImpl: async (options) => {
          runtime = await createAgentSessionRuntimeWithNpmFallback(options);
          runtime.session.agent.streamFunction = streamFunction;
          return runtime;
        },
      });
      const { ref } = await driverWithScript.createSession(workspace, {
        initialModel: { provider, modelId: "scripted" },
      });
      t.after(() => driverWithScript.closeSession(ref));
      await runtime.session.prompt("Load the Unity skill and build the scene.");
      assert.equal(
        seenTools[0]?.includes("skill_unity_helper"),
        false,
        `${provider}: deferred skill starts hidden`,
      );
      assert.equal(
        seenTools[1]?.includes("skill_unity_helper"),
        true,
        `${provider}: tool_search declares the skill on the next call (calls=${call}, tools=${JSON.stringify(seenTools)})`,
      );
      assert.equal(call >= 3, true, `${provider}: the deferred skill tool ran`);
      assert.match(seenResults.join("\n"), /Unity Helper/);
      assert.match(seenResults.join("\n"), /Use the scene workflow to build the scene\./);
      assert.match(seenResults.join("\n"), /build the village scene/);
    }
  },
);

test(
  "skill exposure filters the catalog and registers deferred tools for loopback and cloud models",
  { timeout: 20_000 },
  async (t) => {
    const root = await mkdtemp(join(tmpdir(), "pi-gui-skill-session-"));
    const agentDir = join(root, "agent");
    const workspacePath = join(root, "workspace");
    await mkdir(join(agentDir, "skills"), { recursive: true });
    await mkdir(join(workspacePath, ".agents", "skills", "demo-skill"), { recursive: true });
    await mkdir(join(workspacePath, ".agents", "skills", "plan-skill"), { recursive: true });
    await writeFile(join(agentDir, "auth.json"), "{}");
    await writeFile(join(agentDir, "settings.json"), JSON.stringify({ packages: [] }));
    const demoFile = join(workspacePath, ".agents", "skills", "demo-skill", "SKILL.md");
    await writeFile(
      demoFile,
      `---\ndescription: Demo skill for session exposure tests.\n---\n\n# Demo Skill\n\nRun the demo workflow.\n`,
      "utf8",
    );
    await writeFile(
      join(workspacePath, ".agents", "skills", "plan-skill", "SKILL.md"),
      `---\ndescription: Plan skill for session exposure tests.\n---\n\n# Plan Skill\n\nWrite a short plan.\n`,
      "utf8",
    );
    await writeFile(
      join(agentDir, "models.json"),
      JSON.stringify({
        providers: {
          "local-test": {
            baseUrl: "http://127.0.0.1:9/never-contact",
            apiKey: "LOCAL_TEST_KEY",
            api: "openai-completions",
            models: [{ id: "scripted", contextWindow: 8192, maxTokens: 1024 }],
          },
          "cloud-test": {
            baseUrl: "https://api.example.invalid/v1",
            apiKey: "CLOUD_TEST_KEY",
            api: "openai-completions",
            models: [{ id: "scripted", contextWindow: 8192, maxTokens: 1024 }],
          },
        },
      }),
    );
    const previousAgentDir = process.env.PI_CODING_AGENT_DIR;
    process.env.PI_CODING_AGENT_DIR = agentDir;
    t.after(() => {
      if (previousAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
      else process.env.PI_CODING_AGENT_DIR = previousAgentDir;
    });

    const runtimes: AgentSessionRuntime[] = [];
    let currentRuntime: AgentSessionRuntime | undefined;
    const driver = new PiSdkDriver({
      agentDir,
      catalogFilePath: join(agentDir, "catalogs.json"),
      skillCustomizationPath: join(agentDir, "skills-state.json"),
      createAgentSessionRuntimeImpl: async (options) => {
        currentRuntime = await createAgentSessionRuntimeWithNpmFallback(options);
        runtimes.push(currentRuntime);
        return currentRuntime;
      },
    });
    const workspace = { workspaceId: "skill-session-workspace", path: workspacePath };
    const supervisor = driver.runtimeSupervisor;

    const snapshot = await supervisor.getRuntimeSnapshot(workspace);
    assert.deepEqual(
      snapshot.skillSets.map((set) => [set.id, set.mode]),
      [[GENERAL_SKILL_SET_ID, "catalog"]],
    );
    const demoRecord = snapshot.skills.find((skill) => skill.name === "demo-skill");
    assert.equal(demoRecord?.exposure, "catalog");
    assert.equal(demoRecord?.setId, GENERAL_SKILL_SET_ID);
    assert.equal(demoRecord?.exposureOverride, undefined);
    assert.ok((demoRecord?.catalogTokenEstimate ?? 0) > 10);

    const unity = (await supervisor.createSkillSet(workspace, "Unity", "deferred")).skillSets.find(
      (set) => set.name === "Unity",
    )?.id;
    assert.ok(unity);
    const tempSet = (
      await supervisor.createSkillSet(workspace, "Temporary", "deferred")
    ).skillSets.find((set) => set.name === "Temporary")?.id;
    assert.ok(tempSet);
    assert.equal(
      (await supervisor.getRuntimeSnapshot(workspace)).skillSets.find((set) => set.id === tempSet)
        ?.mode,
      "deferred",
    );
    await supervisor.deleteSkillSet(workspace, tempSet);
    assert.equal(
      (await supervisor.getRuntimeSnapshot(workspace)).skillSets.some((set) => set.id === tempSet),
      false,
    );
    const afterMembership = await supervisor.setSkillSetMembership(workspace, demoFile, unity);
    const demoDeferred = afterMembership.skills.find((skill) => skill.name === "demo-skill");
    assert.equal(demoDeferred?.setId, unity);
    assert.equal(demoDeferred?.exposure, "deferred");
    assert.equal(demoDeferred?.toolName, "skill_demo_skill");

    const afterOverride = await supervisor.setSkillExposure(workspace, demoFile, "off");
    const demoOff = afterOverride.skills.find((skill) => skill.name === "demo-skill");
    assert.equal(demoOff?.exposure, "off");
    assert.equal(demoOff?.exposureOverride, "off");
    const afterClear = await supervisor.setSkillExposure(workspace, demoFile, null);
    assert.equal(
      afterClear.skills.find((skill) => skill.name === "demo-skill")?.exposure,
      "deferred",
    );

    for (const [provider, modelId] of [
      ["local-test", "scripted"],
      ["cloud-test", "scripted"],
    ] as const) {
      const { ref } = await driver.createSession(workspace, {
        initialModel: { provider, modelId },
      });
      t.after(() => driver.closeSession(ref));
      const runtime = currentRuntime!;
      const activeSystemPrompt = runtime.session.systemPrompt;
      assert.equal(
        /demo-skill/.test(activeSystemPrompt),
        false,
        `${provider}: a deferred skill is absent from the system prompt`,
      );
      assert.match(
        activeSystemPrompt,
        /plan-skill/,
        `${provider}: catalog skills remain in the system prompt`,
      );
      const skillTool = runtime.session
        .getAllTools()
        .find((tool) => tool.name === "skill_demo_skill");
      assert.equal(
        skillTool?.exposure,
        "deferred",
        `${provider}: deferred skill tool is registered`,
      );
      assert.equal(
        runtime.session.getActiveToolNames().includes("skill_demo_skill"),
        false,
        `${provider}: a deferred skill tool is not declared before search`,
      );
    }

    const second = await driver.createSession(workspace, {
      initialModel: { provider: "local-test", modelId: "scripted" },
    });
    t.after(() => driver.closeSession(second.ref));
    await supervisor.updateSkillSet(workspace, unity, { mode: "catalog" });
    assert.equal(await driver.reloadSessionWhenIdle(second.ref), "reloaded");
    const reloaded = currentRuntime!;
    assert.match(reloaded.session.systemPrompt, /demo-skill/);
    assert.equal(
      reloaded.session.getAllTools().some((tool) => tool.name === "skill_demo_skill"),
      false,
      "reloading after a set mode change drops the deferred tool",
    );
    assert.equal(
      await readFile(join(agentDir, "skills-state.json"), "utf8").then((raw) =>
        raw.includes("Unity"),
      ),
      true,
    );
  },
);
