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
import { startScriptedOpenAiServer } from "../helpers/scripted-openai-server";
import { chooseAgentPermissionMode } from "../helpers/host-command-approval";

type Note = {
  id: string;
  text: string;
  tags: string[];
  source: { kind: string; id: string; toolName?: string };
};

/**
 * A finished request whose work ended with a real verification becomes a recipe note: "for a
 * request like this, these checks worked". Deterministic via a scripted model; the driver, the
 * notes store and the fingerprint are the real ones.
 */
test("a verified request becomes a project recipe", async () => {
  test.setTimeout(180_000);
  let replies = 0;
  const server = await startScriptedOpenAiServer(() => {
    replies += 1;
    // project_verify is a deferred tool; the model loads it by exact name first, as in a real run.
    if (replies === 1) return { tool: "tool_search", args: { query: "project_verify", limit: 2 } };
    if (replies === 2) return { tool: "project_verify", args: { check: "build" } };
    return { text: "Готово." };
  });
  const profile = await makeUserDataDir();
  const agentDir = join(profile, "agent");
  const workspace = await makeWorkspace("recipe-facts");
  await writeFile(
    join(workspace, "package.json"),
    JSON.stringify({ name: "recipe-fixture", scripts: { build: 'node -e "process.exit(0)"' } }),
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
    await createNamedThread(page, "Recipe facts");
    await chooseAgentPermissionMode(page, "Approve for me");
    const composer = page.getByTestId("composer");
    await composer.fill("Собери проект и подтверди");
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
            return (raw.notes ?? []).filter((note) => note.tags?.includes("recipe")).length;
          } catch {
            return 0;
          }
        },
        { timeout: 30_000 },
      )
      .toBe(1);

    const saved = JSON.parse(await readFile(notesPath, "utf8")) as { notes: Note[] };
    const recipe = saved.notes.find((note) => note.tags.includes("recipe"))!;
    expect(recipe.id).toMatch(/^recipe-[a-z0-9]{6,16}$/);
    expect(recipe.text).toContain("project_verify build");
    expect(recipe.text).toContain("Собери проект");
    expect(recipe.source).toMatchObject({ kind: "tool", toolName: "project_verify" });
  } finally {
    await app.close();
    await server.close();
  }
});
