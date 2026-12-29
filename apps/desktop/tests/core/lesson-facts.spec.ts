import { readFile, writeFile } from "node:fs/promises";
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

type Note = {
  id: string;
  text: string;
  tags: string[];
  source: { kind: string; id: string; toolName?: string };
};

/**
 * End-to-end proof of the micro-skill MVP: a shell command fails, a variant succeeds, and the
 * lesson lands in the project's notes without an extra model call. The scripted model makes the
 * failure→success pair deterministic; everything after the tool results is the real driver.
 */
test("a failed command followed by a working one becomes a project lesson", async () => {
  test.setTimeout(180_000);
  let replies = 0;
  const server = await startScriptedOpenAiServer(() => {
    replies += 1;
    if (replies === 1) return { tool: "bash", args: { command: "node verify.mjs" } };
    if (replies === 2)
      return { tool: "bash", args: { command: "$env:ALLOW='1'; node verify.mjs" } };
    return { text: "Готово." };
  });
  const profile = await makeUserDataDir();
  const agentDir = join(profile, "agent");
  const workspace = await makeWorkspace("lesson-facts");
  await writeFile(
    join(workspace, "verify.mjs"),
    'if (process.env.ALLOW !== "1") { console.error("guard: set ALLOW=1"); process.exit(1); }\nconsole.log("checks passed");\n',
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
  const app = await launchDesktop(profile, {
    agentDir,
    initialWorkspaces: [workspace],
    scrubProviderEnv: true,
    envOverrides: { PI_GUI_LOCAL_ONLY: "1" },
    testMode: "foreground",
  });
  try {
    const page = await app.firstWindow();
    await createNamedThread(page, "Lesson facts");
    await chooseAgentPermissionMode(page, "Approve for me");
    const composer = page.getByTestId("composer");
    await composer.fill("Проверь команду");
    await composer.press("Enter");
    await expect(page.locator(".timeline-item--assistant .message__content").last()).toContainText(
      "Готово",
      { timeout: 60_000 },
    );

    const notesPath = join(workspace, ".pi", "project-notes.json");
    await expect
      .poll(
        async () => {
          try {
            const raw = JSON.parse(await readFile(notesPath, "utf8")) as { notes?: Note[] };
            return (raw.notes ?? []).filter((note) => note.tags?.includes("lesson")).length;
          } catch {
            return 0;
          }
        },
        { timeout: 30_000 },
      )
      .toBe(1);

    const saved = JSON.parse(await readFile(notesPath, "utf8")) as { notes: Note[] };
    const lesson = saved.notes.find((note) => note.tags.includes("lesson"))!;
    expect(lesson.id).toMatch(/^lesson-[a-z0-9]{6,16}$/);
    expect(lesson.text).toContain("node verify.mjs");
    expect(lesson.text).toContain("ALLOW");
    expect(lesson.tags).toContain("bash");
    expect(lesson.source).toMatchObject({ kind: "tool", toolName: "bash" });
  } finally {
    await app.close();
    await server.close();
  }
});
