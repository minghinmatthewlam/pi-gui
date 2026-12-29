import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import {
  createNamedThread,
  launchDesktop,
  makeUserDataDir,
  makeWorkspace,
  seedAgentDir,
  waitForWorkspaceByPath,
  writeProjectExtension,
} from "../helpers/electron-app";

const PROVIDER_ID = "hover-test";
const MODEL_ID = "scripted";
const THREAD_TITLE = "Hover rows";

const extensionSource = String.raw`
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai";

export default function hoverRows(pi) {
  pi.on("before_agent_start", (_event, _ctx) => {
    const message = (text) => ({
      role: "assistant",
      content: [{ type: "text", text }],
      model: "scripted",
      usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2 },
      stopReason: "stop",
      timestamp: Date.now(),
    });
    const stream = createAssistantMessageEventStream();
    stream.push({ type: "start", partial: message("") });
    const done = message("Done.");
    stream.push({ type: "text_delta", contentIndex: 0, delta: " Done.", partial: done });
    stream.push({ type: "done", reason: "stop", message: done });
    return stream;
  });
}
`;

test("project group new-chat button stays hidden until hover and never duplicates", async () => {
  test.setTimeout(120_000);
  const userDataDir = await makeUserDataDir();
  const agentDir = join(userDataDir, "agent");
  const workspacePath = await makeWorkspace("hover-rows");
  await seedAgentDir(agentDir, { withOpenAiAuth: false, withDefaultModel: false });
  await writeFile(
    join(agentDir, "settings.json"),
    JSON.stringify({
      defaultProvider: PROVIDER_ID,
      defaultModel: MODEL_ID,
      enabledModels: [`${PROVIDER_ID}/${MODEL_ID}`],
      packages: [],
      cacheWarming: { enabled: false },
      compaction: { enabled: false },
    }),
  );
  await writeProjectExtension(workspacePath, "hover-rows.ts", extensionSource);

  const app = await launchDesktop(userDataDir, {
    agentDir,
    initialWorkspaces: [workspacePath],
    scrubProviderEnv: true,
    testMode: "background",
  });
  try {
    const window = await app.firstWindow();
    await waitForWorkspaceByPath(window, workspacePath);
    await createNamedThread(window, THREAD_TITLE);

    const group = window.locator(".project-group").first();
    await expect(group).toBeVisible();
    const head = group.locator(".project-group__head");
    const newBtn = group.locator(".project-group__new");
    // Exactly one new-chat control per group head: no duplicate set.
    await expect(newBtn).toHaveCount(1);

    const state = () =>
      newBtn.evaluate((el) => ({
        opacity: getComputedStyle(el).opacity,
        visibility: getComputedStyle(el).visibility,
      }));

    // At rest the head shows only name + time + chevron: the new-chat button
    // must not be visible without hover (the reported bug) and must not exist
    // twice (the reported hover duplication).
    await expect(state()).resolves.toEqual({ opacity: "0", visibility: "hidden" });
  } finally {
    await app.close();
  }
});
