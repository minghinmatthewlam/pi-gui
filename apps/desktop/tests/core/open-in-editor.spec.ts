import { expect, test } from "@playwright/test";
import {
  createNamedThread,
  launchDesktop,
  makeUserDataDir,
  makeWorkspace,
} from "../helpers/electron-app";

test("minimal topbar keeps editor discovery available through the host contract", async () => {
  const workspace = await makeWorkspace("open-in-editor");
  const harness = await launchDesktop(await makeUserDataDir(), { initialWorkspaces: [workspace] });
  try {
    const window = await harness.firstWindow();
    await createNamedThread(window, "Editor target");
    await expect(window.getByTestId("toggle-side-panel")).toBeVisible();
    await expect(window.getByTestId("open-in-editor")).toHaveCount(0);
    await expect(window.getByTestId("open-in-editor-menu-trigger")).toHaveCount(0);
    const list = await window.evaluate(() => {
      const app = globalThis.window.piApp;
      if (!app) throw new Error("Missing desktop bridge");
      return app.listEditors();
    });
    expect(new Set(list.editors.map((editor) => editor.id)).size).toBe(list.editors.length);
    for (const editor of list.editors) {
      expect(editor.id).toBeTruthy();
      expect(editor.label).toBeTruthy();
    }
    if (list.preferredEditorId)
      expect(list.editors.some((editor) => editor.id === list.preferredEditorId)).toBe(true);
  } finally {
    await harness.close();
  }
});
