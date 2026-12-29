import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import {
  createNamedThread,
  launchDesktop,
  makeUserDataDir,
  makeWorkspace,
  seedAgentDir,
} from "../helpers/electron-app";
import { startScriptedOpenAiServer } from "../helpers/scripted-openai-server";
import { chooseAgentPermissionMode } from "../helpers/host-command-approval";

const PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

/**
 * A Playwright failure screenshot must be readable by the agent: `read` returns an image block for
 * a PNG under the project's `test-results` folder. Session 01a26f09 tried this, got ENOENT and
 * copied the file by hand; the path had been removed by the next Playwright run, but the
 * capability itself has to stay covered.
 */
test("read returns an image for a Playwright screenshot under test-results", async () => {
  test.setTimeout(180_000);
  let replies = 0;
  const server = await startScriptedOpenAiServer(() => {
    replies += 1;
    return replies === 1
      ? { tool: "read", args: { path: "test-results/read-png/test-failed-1.png" } }
      : { text: "ок" };
  });
  const profile = await makeUserDataDir();
  const agentDir = join(profile, "agent");
  const workspace = await makeWorkspace("read-png");
  await mkdir(join(workspace, "test-results", "read-png"), { recursive: true });
  await writeFile(
    join(workspace, "test-results", "read-png", "test-failed-1.png"),
    Buffer.from(PNG_BASE64, "base64"),
  );
  await seedAgentDir(agentDir, { withOpenAiAuth: false, withDefaultModel: false });
  await writeFile(
    join(agentDir, "models.json"),
    JSON.stringify({
      providers: {
        "ui-test": {
          api: "openai-completions",
          baseUrl: server.baseUrl,
          apiKey: "local",
          models: [
            { id: "scripted", contextWindow: 32768, maxTokens: 4096, input: ["text", "image"] },
          ],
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
  const app = await launchDesktop(profile, {
    agentDir,
    initialWorkspaces: [workspace],
    scrubProviderEnv: true,
    envOverrides: { PI_GUI_LOCAL_ONLY: "1" },
    testMode: "foreground",
  });
  try {
    const page = await app.firstWindow();
    await createNamedThread(page, "Read PNG");
    await chooseAgentPermissionMode(page, "Approve for me");
    const composer = page.getByTestId("composer");
    await composer.fill("Посмотри скриншот падения");
    await composer.press("Enter");
    await expect(page.locator(".timeline-item--assistant .message__content").last()).toContainText(
      "ок",
      { timeout: 60_000 },
    );

    const sessionsRoot = join(profile, "agent", "sessions");
    const file = await (async () => {
      for (const folder of await readdir(sessionsRoot, { withFileTypes: true })) {
        if (!folder.isDirectory()) continue;
        for (const name of await readdir(join(sessionsRoot, folder.name)))
          if (name.endsWith(".jsonl")) return join(sessionsRoot, folder.name, name);
      }
      return undefined;
    })();
    expect(file).toBeTruthy();
    const lines = (await readFile(file!, "utf8")).split("\n").filter(Boolean);
    type Entry = {
      message?: {
        role?: string;
        toolName?: string;
        isError?: boolean;
        content?: { type?: string }[];
      };
    };
    const readResult = lines
      .map((line) => JSON.parse(line) as Entry)
      .find((entry) => entry.message?.toolName === "read" && entry.message?.role === "toolResult");
    expect(readResult?.message?.isError).toBe(false);
    const hasImage = (readResult?.message?.content ?? []).some((block) => block.type === "image");
    expect(hasImage).toBe(true);
  } finally {
    await app.close();
    await server.close();
  }
});
