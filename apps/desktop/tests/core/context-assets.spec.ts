import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test, expect } from "@playwright/test";
import {
  launchDesktop,
  makeUserDataDir,
  makeWorkspace,
  seedAgentDir,
  createNamedThread,
} from "../helpers/electron-app";
import { chooseAgentPermissionMode } from "../helpers/host-command-approval";
import { startScriptedOpenAiServer, type ScriptedReply } from "../helpers/scripted-openai-server";

test("old write arguments and images can be recovered through the visible Pi tool loop", async () => {
  test.setTimeout(120_000);
  const original = "ORIGINAL_CONTENT\n" + "historical body\n".repeat(500);
  const steps: ScriptedReply[] = [
    { tool: "write", args: { path: "history.txt", content: original } },
    { tool: "write", args: { path: "history.txt", content: "replacement" } },
    { tool: "write", args: { path: "second.txt", content: "recent" } },
    ...[1, 2, 3].map((n) => ({ tool: "read", args: { path: `image-${n}.png` } })),
    { tool: "tool_search", args: { query: "transcript_output", limit: 1 } },
    {
      tool: "transcript_output",
      args: {
        id: "scripted-call-1",
        source: "arguments",
        field: "/content",
        offset: 0,
        limit: 1000,
      },
    },
    { tool: "transcript_output", args: { id: "scripted-call-4", source: "image", imageIndex: 0 } },
  ];
  let step = 0;
  const server = await startScriptedOpenAiServer((request) => {
    if (step < steps.length) return steps[step++]!;
    expect(
      request.messages.some(
        (message) =>
          message.content.includes("Saved arguments") &&
          message.content.includes("ORIGINAL_CONTENT"),
      ),
    ).toBe(true);
    expect(request.messages.filter((message) => message.imageCount).length).toBeGreaterThanOrEqual(
      2,
    );
    return { text: "ASSET_RECOVERY_OK: original arguments and historical image received." };
  });
  const userDataDir = await makeUserDataDir();
  const agentDir = join(userDataDir, "agent");
  const workspace = await makeWorkspace("context-assets");
  await seedAgentDir(agentDir, { withOpenAiAuth: false, withDefaultModel: false });
  await writeFile(
    join(agentDir, "settings.json"),
    JSON.stringify({
      defaultProvider: "lmstudio",
      defaultModel: "assets",
      enabledModels: ["lmstudio/assets"],
      compaction: { enabled: false },
    }),
  );
  await writeFile(
    join(agentDir, "models.json"),
    JSON.stringify({
      providers: {
        lmstudio: {
          baseUrl: server.baseUrl,
          api: "openai-completions",
          apiKey: "fixture",
          models: [
            { id: "assets", contextWindow: 65536, maxTokens: 4096, input: ["text", "image"] },
          ],
        },
      },
    }),
  );
  // Valid synthetic 64x64 PNG; small enough to stay unmodified by the SDK.
  const png = Buffer.concat([
    Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAIAAAAlC+aJAAACW0lEQVR4nM3SV1cIAAAF4BsZZVPJzNYSIptKKDMaVIjsvfcqI4Si7FmZUQkNe1eUPYuUvffe4x84577df/A9fECpag3aeA+avHDtrsPnc9/8LVnV3sVr4KQFa3YeOnfn9Z8SVeq39hwwcf7qmIOZOa9+F7eo5+zRf0Lwqh0HMm6//FWscl2nbv3Gz1u5ff/ZWy9+Fq1k59g1YNzcFdtSzmQ//1GkYp1W7n3Hzlm+NTk969l34wq2Lbv0GTM7YktS2s2n34zK27To7D86KHxzYuqNJ18Ll7Nu3qn3qMBl0ftOX3/8pZC5VbOOvUbOWhq199S1R58LlrVs2qHniJlhkXtOXn34qYBZ7Sbt/YbPCN2UADnRiSsPPhqa1mrs5jts+pKNu49fvv8hv0nNRq4+Q6ct3hB/7NK99/nK1HBo12PI1EXr445ehJzo7juD0tUbtu0+eErIutgjF/Le/v8I5ETkWsiJyLWQE5FrISci10JORK6FnIhcCzkRuRZyInIt5ETkWsiJyLWQE5FrISci10JORK6FnIhcCzkRuRZyInIt5ETkWsiJyLWQE5FrISci10JORK6FnIhcCzkRuRZyInIt5ETkWsiJyLWQE5FrISci10JORK6FnIhcCzkRuRZyInIt5ETkWsiJyLWQE5FrISci10JORK6FnIhcCzkRuRZyInIt5ETkWsiJyLWQE5FrISci10JORK6FnIhcCzkRuRZyInIt5ETkWsiJyLWQE5FrISci10JORK6FnIhcCzkRuRZyInIt5ETkWsiJyLWQE5FrISci10JORK79BxjK6VppGJzFAAAAAElFTkSuQmCC",
      "base64",
    ),
    Buffer.alloc(2048),
  ]);
  for (const n of [1, 2, 3]) await writeFile(join(workspace, `image-${n}.png`), png);
  const harness = await launchDesktop(userDataDir, {
    agentDir,
    initialWorkspaces: [workspace],
    scrubProviderEnv: true,
    envOverrides: { PI_GUI_LOCAL_ONLY: "1" },
    testMode: "foreground",
  });
  try {
    const window = await harness.firstWindow();
    await createNamedThread(window, "Historical assets");
    await chooseAgentPermissionMode(window, "Approve for me");
    await window
      .getByTestId("composer")
      .fill("Run the synthetic historical argument and image recovery workflow.");
    await window.getByTestId("composer").press("Enter");
    await expect(window.locator(".timeline-item--assistant").last()).toContainText(
      "ASSET_RECOVERY_OK",
      { timeout: 60_000 },
    );
    expect(await readFile(join(workspace, "history.txt"), "utf8")).toBe("replacement");
    expect(
      server.requests.some((request) =>
        request.messages.some(
          (message) =>
            message.content.includes("Historical data omitted") &&
            message.content.includes('"source":"image"'),
        ),
      ),
    ).toBe(true);
    const audit = (await readFile(join(userDataDir, "audit", "lifecycle.jsonl"), "utf8"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(
      audit.some(
        (event) =>
          event.event === "context_projection" &&
          Number(event.messagesBeforeBytes) > Number(event.messagesAfterBytes) + 6000,
      ),
    ).toBe(true);
    await window.screenshot({ path: test.info().outputPath("asset-recovery.png") });
  } finally {
    await harness.close();
    await server.close();
  }
});

test("a write or edit that copies the omission notice is refused and leaves the file intact", async () => {
  test.setTimeout(120_000);
  const real = "REAL CONTENT\n" + "kept body\n".repeat(50);
  // Copied from a session where the model wrote this notice into its files with an invented ID.
  const notice =
    '[Historical data omitted from this request. Recover with transcript_output({"id":"call_invented","source":"arguments","field":"/content","offset":0}); load it with tool_search first.]';
  const steps: ScriptedReply[] = [
    { tool: "write", args: { path: "guarded.txt", content: real } },
    { tool: "write", args: { path: "guarded.txt", content: notice } },
    {
      tool: "edit",
      args: { path: "guarded.txt", edits: [{ oldText: "REAL", newText: notice }] },
    },
    { tool: "write", args: { path: "fresh.txt", content: notice } },
    { tool: "tool_search", args: { query: "transcript_output", limit: 1 } },
    { tool: "transcript_output", args: { id: "call_invented", source: "arguments", offset: 0 } },
  ];
  let step = 0;
  const server = await startScriptedOpenAiServer(() =>
    step < steps.length ? steps[step++]! : { text: "NOTICE_GUARD_OK" },
  );
  const userDataDir = await makeUserDataDir();
  const agentDir = join(userDataDir, "agent");
  const workspace = await makeWorkspace("notice-guard");
  await seedAgentDir(agentDir, { withOpenAiAuth: false, withDefaultModel: false });
  await writeFile(
    join(agentDir, "settings.json"),
    JSON.stringify({
      defaultProvider: "lmstudio",
      defaultModel: "guard",
      enabledModels: ["lmstudio/guard"],
      compaction: { enabled: false },
    }),
  );
  await writeFile(
    join(agentDir, "models.json"),
    JSON.stringify({
      providers: {
        lmstudio: {
          baseUrl: server.baseUrl,
          api: "openai-completions",
          apiKey: "fixture",
          models: [{ id: "guard", contextWindow: 65536, maxTokens: 4096, input: ["text"] }],
        },
      },
    }),
  );
  const harness = await launchDesktop(userDataDir, {
    agentDir,
    initialWorkspaces: [workspace],
    scrubProviderEnv: true,
    envOverrides: { PI_GUI_LOCAL_ONLY: "1" },
    testMode: "foreground",
  });
  try {
    const window = await harness.firstWindow();
    await createNamedThread(window, "Notice guard");
    await chooseAgentPermissionMode(window, "Approve for me");
    await window.getByTestId("composer").fill("Run the synthetic notice-copy workflow.");
    await window.getByTestId("composer").press("Enter");
    await expect(window.locator(".timeline-item--assistant").last()).toContainText(
      "NOTICE_GUARD_OK",
      { timeout: 60_000 },
    );
    expect(await readFile(join(workspace, "guarded.txt"), "utf8")).toBe(real);
    await expect(readFile(join(workspace, "fresh.txt"))).rejects.toMatchObject({
      code: "ENOENT",
    });
    const reasons = server.requests
      .flatMap((request) => request.messages.map((message) => message.content))
      .filter((content) => content.includes("service notice"));
    expect(
      reasons.some(
        (reason) =>
          reason.includes("nothing was written") && reason.includes('"id":"scripted-call-1"'),
      ),
    ).toBe(true);
    expect(reasons.some((reason) => reason.includes("nothing was changed"))).toBe(true);
    expect(reasons.some((reason) => reason.includes("No earlier write to this path"))).toBe(true);
    // An invented ID, as in the reported session, names the calls that do exist.
    expect(
      server.requests.some((request) =>
        request.messages.some(
          (message) =>
            message.content.includes("Recent successful write and edit calls") &&
            message.content.includes('"id":"scripted-call-1"'),
        ),
      ),
    ).toBe(true);
    await window.screenshot({ path: test.info().outputPath("notice-guard.png") });
  } finally {
    await harness.close();
    await server.close();
  }
});
