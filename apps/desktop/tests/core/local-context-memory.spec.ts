import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import {
  createNamedThread,
  launchDesktop,
  makeUserDataDir,
  makeWorkspace,
  seedAgentDir,
  type PiAppWindow,
} from "../helpers/electron-app";
import { startScriptedOpenAiServer } from "../helpers/scripted-openai-server";

test("local compaction preserves task facts and memory limits save through the settings UI", async () => {
  test.setTimeout(120_000);
  const server = await startScriptedOpenAiServer((request) => {
    const userIndex = request.messages.map((message) => message.role).lastIndexOf("user");
    if (!request.messages[userIndex]?.content.includes("Find the original UTF-8 instruction"))
      return { text: "Fixture response." };
    const outputs = request.messages
      .slice(userIndex + 1)
      .filter((message) => message.role === "tool");
    const original = outputs.find((message) => message.content.startsWith("Saved output ("));
    if (original) return { text: `Recovered original: ${original.content}` };
    const found = outputs.find((message) => message.content.includes('"hits":'));
    if (found) {
      const data = JSON.parse(found.content.slice(found.content.indexOf('{"hits":'))) as {
        hits: { id: string; offset: number }[];
      };
      const hit = data.hits[0]!;
      return { tool: "transcript_output", args: { id: hit.id, offset: hit.offset, limit: 1000 } };
    }
    if (!request.toolNames.includes("transcript_output"))
      return { tool: "tool_search", args: { query: "transcript_output", limit: 1 } };
    return { tool: "transcript_output", args: { query: "UTF-8", limit: 3 } };
  });
  const userDataDir = await makeUserDataDir();
  const agentDir = join(userDataDir, "agent");
  const workspacePath = await makeWorkspace("local-context-memory");
  await seedAgentDir(agentDir, { withOpenAiAuth: false, withDefaultModel: false });
  await writeFile(
    join(agentDir, "settings.json"),
    JSON.stringify({
      defaultProvider: "lmstudio",
      defaultModel: "scripted",
      enabledModels: ["lmstudio/scripted"],
      compaction: { enabled: false, keepRecentTokens: 1 },
    }),
  );
  await writeFile(
    join(agentDir, "models.json"),
    JSON.stringify({
      providers: {
        lmstudio: {
          baseUrl: server.baseUrl,
          api: "openai-completions",
          apiKey: "unused",
          models: [{ id: "scripted", contextWindow: 32768, maxTokens: 4096 }],
        },
      },
    }),
  );
  const harness = await launchDesktop(userDataDir, {
    agentDir,
    initialWorkspaces: [workspacePath],
    scrubProviderEnv: true,
    envOverrides: { PI_GUI_LOCAL_ONLY: "1" },
    testMode: "foreground",
  });
  try {
    const window = await harness.firstWindow();
    await createNamedThread(window, "Context and memory");
    const composer = window.getByTestId("composer");
    for (const [index, text] of ["Keep the public API stable.", "Also preserve UTF-8."].entries()) {
      await composer.fill(text);
      await composer.press("Enter");
      await expect(window.locator(".timeline-item--assistant")).toHaveCount(index + 1);
      await expect(composer).toBeEnabled();
    }
    await composer.fill("/compact");
    await composer.press("Enter");
    const summary = window.locator(".timeline-item--summary-card");
    await expect(summary).toContainText("tokens before");
    await expect(summary).toContainText("in summary");
    await summary.locator("summary").click();
    await expect(summary).toContainText("Fixture response.");
    await composer.fill("Continue with the task.");
    await composer.press("Enter");
    await expect
      .poll(() =>
        server.requests.some((request) =>
          JSON.stringify(request.messages).includes("Continue with the task."),
        ),
      )
      .toBe(true);
    const payload = JSON.stringify(
      server.requests.find((request) =>
        JSON.stringify(request.messages).includes("Continue with the task."),
      )?.messages,
    );
    expect(payload).toContain("Keep the public API stable.");
    expect(payload).toContain("preserve UTF-8.");
    expect(payload).toContain("Latest user instruction (entry ");
    expect(payload).toContain("reconcile outdated blockers or requests for confirmation");
    await composer.fill("Find the original UTF-8 instruction in saved history.");
    await composer.press("Enter");
    await expect(window.locator(".timeline-item--assistant").last()).toContainText(
      "Recovered original:",
    );
    await expect(window.locator(".timeline-item--assistant").last()).toContainText(
      "Also preserve UTF-8.",
    );
    await expect(composer).toBeEnabled();
    await window.screenshot({ path: test.info().outputPath("history-recovery.png") });
    const audit = (await readFile(join(userDataDir, "audit", "lifecycle.jsonl"), "utf8"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(
      audit.some(
        (event) => event.event === "context_projection" && event.measurement === "json_utf8_bytes",
      ),
    ).toBe(true);
    expect(
      audit.some(
        (event) =>
          event.event === "context_compaction_result" &&
          event.reason === "manual" &&
          event.outcome === "completed",
      ),
    ).toBe(true);
    expect(
      JSON.stringify(audit.filter((event) => String(event.event).startsWith("context_"))),
    ).not.toContain("preserve UTF-8");
    await window.screenshot({ path: test.info().outputPath("compaction.png") });
    await window.getByRole("button", { name: "Settings", exact: true }).click();
    const settings = window.getByTestId("settings-surface");
    await settings.getByRole("button", { name: "Models", exact: true }).click();
    const limit = settings.getByRole("spinbutton", { name: /RAM limit for .*scripted.*GiB/ });
    const panel = settings.locator(".model-ram-limit");
    await expect(panel).toContainText("Off");
    await limit.fill("9");
    await limit.press("Enter");
    await expect(panel).toContainText("reload at 9 GiB");
    expect(JSON.parse(await readFile(join(userDataDir, "model-ram-limits.json"), "utf8"))).toEqual({
      scripted: 9,
    });
    await window.screenshot({ path: test.info().outputPath("memory-settings.png") });
    await limit.fill("");
    await limit.press("Enter");
    await expect(panel).toContainText("Off");
    expect(JSON.parse(await readFile(join(userDataDir, "model-ram-limits.json"), "utf8"))).toEqual(
      {},
    );
    await window.getByRole("button", { name: "Back to app", exact: true }).click();
    await expect(window.getByTestId("header-memory")).toContainText(/RAM \d+%/);
    await test.info().attach("memory-sample", {
      body: JSON.stringify(
        await window.evaluate(() =>
          (globalThis as unknown as PiAppWindow).piApp!.readMemoryUsage(),
        ),
      ),
      contentType: "application/json",
    });
    await window.screenshot({ path: test.info().outputPath("header-memory.png") });
  } finally {
    await harness.close();
    await server.close();
  }
});
