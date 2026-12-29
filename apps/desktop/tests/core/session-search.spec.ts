import { readFile, readdir, writeFile, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import {
  createNamedThread,
  launchDesktop,
  makeUserDataDir,
  makeWorkspace,
  seedAgentDir,
} from "../helpers/electron-app";
import { chooseAgentPermissionMode } from "../helpers/host-command-approval";
import { startScriptedOpenAiServer } from "../helpers/scripted-openai-server";

/**
 * End-to-end proof that the deferred session_search tool reaches real history: the scripted
 * model discovers it through tool_search by exact name, calls it, and the app answers from a
 * seeded past session. The seeded file must stay byte-identical (the index is a projection).
 */
test("the agent recalls a stored message from another session", async () => {
  test.setTimeout(180_000);
  let replies = 0;
  const server = await startScriptedOpenAiServer(() => {
    replies += 1;
    if (replies === 1) return { tool: "tool_search", args: { query: "session_search" } };
    if (replies === 2) return { tool: "session_search", args: { query: "needle-token" } };
    return { text: "Recalled." };
  });

  const profile = await makeUserDataDir();
  const agentDir = join(profile, "agent");
  const workspace = await makeWorkspace("session-search");
  await seedAgentDir(agentDir, { withOpenAiAuth: false, withDefaultModel: false });
  await writeFile(
    join(agentDir, "models.json"),
    JSON.stringify({
      providers: {
        "ui-test": {
          api: "openai-completions",
          baseUrl: server.baseUrl,
          apiKey: "local",
          models: [{ id: "scripted", contextWindow: 32768, maxTokens: 4096 }],
        },
      },
    }),
  );
  await writeFile(
    join(agentDir, "settings.json"),
    JSON.stringify({
      defaultProvider: "ui-test",
      defaultModel: "scripted",
      packages: [],
      cacheWarming: "off",
      compaction: { enabled: false },
    }),
  );

  const seededPath = join(agentDir, "sessions", "seeded-project", "seeded-session.jsonl");
  await mkdir(join(agentDir, "sessions", "seeded-project"), { recursive: true });
  const seeded = [
    JSON.stringify({
      type: "session",
      version: 1,
      id: "seeded-session",
      timestamp: "2026-12-01T09:00:00.000Z",
    }),
    JSON.stringify({
      type: "message",
      timestamp: "2026-12-01T09:01:00.000Z",
      message: {
        role: "user",
        content: [{ type: "text", text: "Our secret needle-token is 4242." }],
      },
    }),
    JSON.stringify({
      type: "message",
      timestamp: "2026-12-01T09:02:00.000Z",
      message: { role: "assistant", content: [{ type: "text", text: "Stored for later." }] },
    }),
  ].join("\n");
  await writeFile(seededPath, `${seeded}\n`);

  const app = await launchDesktop(profile, {
    agentDir,
    initialWorkspaces: [workspace],
    scrubProviderEnv: true,
    envOverrides: { PI_GUI_LOCAL_ONLY: "1" },
    testMode: "foreground",
  });
  try {
    const page = await app.firstWindow();
    await createNamedThread(page, "Session search");
    await chooseAgentPermissionMode(page, "Approve for me");
    const composer = page.getByTestId("composer");
    await composer.fill("What did we say about needle-token earlier?");
    await composer.press("Enter");
    await expect(page.locator(".timeline-item--assistant .message__content").last()).toContainText(
      "Recalled",
      { timeout: 90_000 },
    );

    const sessionFiles: string[] = [];
    for (const project of await readdir(join(agentDir, "sessions"))) {
      const directory = join(agentDir, "sessions", project);
      for (const name of await readdir(directory)) {
        if (name.endsWith(".jsonl") && name !== "seeded-session.jsonl") {
          sessionFiles.push(join(directory, name));
        }
      }
    }
    const appSession = await readFile(sessionFiles[0]!, "utf8");
    expect(appSession).toContain("session_search");
    expect(appSession).toContain("needle-token");
    expect(appSession).toContain("4242");

    expect(await readFile(seededPath, "utf8")).toBe(`${seeded}\n`);
  } finally {
    await app.close();
    await server.close();
  }
});
