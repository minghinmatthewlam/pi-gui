import { createServer } from "node:http";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import {
  createNamedThread,
  launchDesktop,
  makeUserDataDir,
  makeWorkspace,
} from "../helpers/electron-app";
import { startScriptedOpenAiServer } from "../helpers/scripted-openai-server";
import { chooseAgentPermissionMode, waitForAutomaticRun } from "../helpers/host-command-approval";

test("agent starts self-check with the chat model and reads its queued status on real Electron", async () => {
  test.setTimeout(120000);
  let step = 0;
  const provider = await startScriptedOpenAiServer(() => {
    step++;
    if (step === 1) return { tool: "tool_search", args: { query: "agent_self_check", limit: 1 } };
    if (step === 2) return { tool: "agent_self_check", args: { action: "run" } };
    if (step === 3)
      return { tool: "agent_self_check", args: { action: "status", runId: "electron-proof-run" } };
    return { text: "Self-check queued: electron-proof-run. All five stages will run." };
  });
  type RequestBody = { connection?: { modelId: string; baseUrl: string; contextWindow: number } };
  const requests: { method: string | undefined; url: string | undefined; body: RequestBody }[] = [];
  const service = createServer((req, res) => {
    if (req.url === "/api/health") {
      res.end(
        JSON.stringify({ ok: true, service: "pigui-agent-test", apiVersion: 3, fresh: true }),
      );
      return;
    }
    const handle = async () => {
      let text = "";
      for await (const chunk of req) text += String(chunk);
      requests.push({
        method: req.method,
        url: req.url,
        body: text ? (JSON.parse(text) as RequestBody) : {},
      });
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({ run: { id: "electron-proof-run", status: "queued", stages: [] } }));
    };
    handle().catch((error) => res.destroy(error as Error));
  });
  await new Promise<void>((resolve) => service.listen(0, "127.0.0.1", resolve));
  const address = service.address();
  if (!address || typeof address === "string") throw Error("No test service address");
  const userDataDir = await makeUserDataDir();
  const agentDir = join(userDataDir, "agent");
  await mkdir(agentDir, { recursive: true });
  await writeFile(join(agentDir, "auth.json"), "{}");
  await writeFile(
    join(agentDir, "settings.json"),
    JSON.stringify({
      packages: [],
      defaultProvider: "lmstudio",
      defaultModel: "scripted",
      enabledModels: ["lmstudio/scripted"],
    }),
  );
  await writeFile(
    join(agentDir, "models.json"),
    JSON.stringify({
      providers: {
        lmstudio: {
          baseUrl: provider.baseUrl,
          api: "openai-completions",
          apiKey: "fixture-key",
          models: [{ id: "scripted", contextWindow: 32768, maxTokens: 4096 }],
        },
      },
    }),
  );
  const workspace = await makeWorkspace("agent-self-check");
  const harness = await launchDesktop(userDataDir, {
    agentDir,
    initialWorkspaces: [workspace],
    scrubProviderEnv: true,
    testMode: "foreground",
    envOverrides: {
      PI_GUI_LOCAL_ONLY: "1",
      PI_GUI_SELF_CHECK_URL: `http://127.0.0.1:${address.port}`,
    },
  });
  try {
    const window = await harness.firstWindow();
    await createNamedThread(window, "Agent self-check proof");
    await chooseAgentPermissionMode(window, "Approve for me");
    await window
      .getByTestId("composer")
      .fill("Run all five self-check stages and report the run ID.");
    await window.getByTestId("composer").press("Enter");
    await waitForAutomaticRun(window);
    await expect(window.getByTestId("transcript")).toContainText(
      "Self-check queued: electron-proof-run.",
    );
    expect(requests[0]?.method).toBe("POST");
    expect(requests[0]?.body.connection?.modelId).toBe("scripted");
    expect(requests[0]?.body.connection?.baseUrl).toBe(provider.baseUrl);
    expect(requests[0]?.body.connection?.contextWindow).toBe(32768);
    expect(requests[1]?.url).toBe("/api/runs/electron-proof-run");
    const transcript = await window.getByTestId("transcript").innerText();
    expect(transcript).not.toContain("fixture-key");
    await window.screenshot({ path: test.info().outputPath("self-check-electron.png") });
  } finally {
    await harness.close();
    await provider.close();
    await new Promise<void>((resolve) => service.close(() => resolve()));
  }
});
