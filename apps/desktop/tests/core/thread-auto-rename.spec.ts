import { expect, test } from "@playwright/test";
import {
  createNamedThread,
  getDesktopState,
  launchDesktop,
  makeUserDataDir,
  makeWorkspace,
  writeProjectExtension,
} from "../helpers/electron-app";

const extensionSource = `
import { registerThreadMenuItem } from ${JSON.stringify(require.resolve("@pi-gui/extension-ui"))};
export default function extension(pi) {
  const registration = registerThreadMenuItem(pi, {
    id: "name-thread", title: "Name with extension", command: "name-ai"
  });
  pi.registerCommand("remove-menu", {
    description: "Remove the extension menu item",
    handler: async () => { registration.dispose(); },
  });
}
`;
const namingExtensionSource = `
export default function namingExtension(pi) {
  pi.registerCommand("name-ai", {
    description: "Name this session",
    handler: async () => { pi.setSessionName("Renamed by extension"); },
  });
}
`;

test("extension menu command targets an inactive thread, preserves drafts and persists its name", async () => {
  const userDataDir = await makeUserDataDir();
  const workspacePath = await makeWorkspace("extension-thread-menu");
  await writeProjectExtension(workspacePath, "thread-menu.ts", extensionSource);
  await writeProjectExtension(workspacePath, "naming.ts", namingExtensionSource);
  const setup = await launchDesktop(userDataDir, {
    initialWorkspaces: [workspacePath],
    testMode: "background",
  });
  try {
    const window = await setup.firstWindow();
    await createNamedThread(window, "Target thread");
    await createNamedThread(window, "Active thread");
  } finally {
    await setup.close();
  }
  const harness = await launchDesktop(userDataDir, {
    initialWorkspaces: [workspacePath],
    testMode: "background",
  });
  try {
    const window = await harness.firstWindow();
    const before = await getDesktopState(window);
    const composer = window.getByTestId("composer");
    await composer.fill("Keep this draft");
    const target = window.locator(".session-row", { hasText: "Target thread" }).first();
    await target.click({ button: "right" });
    await target.getByRole("menu").getByRole("button", { name: "Name with extension" }).click();
    await expect(window.locator(".session-row", { hasText: "Renamed by extension" })).toBeVisible();
    await expect(window.locator(".chat-header__title")).toHaveText("Active thread");
    await expect(composer).toHaveValue("Keep this draft");
    const after = await getDesktopState(window);
    expect(after.selectedSessionId).toBe(before.selectedSessionId);
    await expect(window.locator(".timeline")).not.toContainText("/name-ai");
    await window.locator(".session-row", { hasText: "Renamed by extension" }).first().click();
    await expect(window.locator(".chat-header__title")).toHaveText("Renamed by extension");
    await window.getByTestId("thread-header-menu").click();
    await expect(
      window.locator(".chat-header__menu").getByRole("button", { name: "Name with extension" }),
    ).toBeVisible();
  } finally {
    await harness.close();
  }
  const reopened = await launchDesktop(userDataDir, { testMode: "background" });
  try {
    const window = await reopened.firstWindow();
    await expect(window.locator(".session-row", { hasText: "Renamed by extension" })).toBeVisible();
  } finally {
    await reopened.close();
  }
});

test("disposed menu registrations disappear and stale action ids cannot run", async () => {
  const workspacePath = await makeWorkspace("extension-thread-menu-dispose");
  await writeProjectExtension(workspacePath, "thread-menu.ts", extensionSource);
  await writeProjectExtension(workspacePath, "naming.ts", namingExtensionSource);
  const harness = await launchDesktop(await makeUserDataDir(), {
    initialWorkspaces: [workspacePath],
    testMode: "background",
  });
  try {
    const window = await harness.firstWindow();
    await createNamedThread(window, "Disposable action");
    const state = await getDesktopState(window);
    const target = { workspaceId: state.selectedWorkspaceId, sessionId: state.selectedSessionId };
    const items = await window.evaluate(
      (target) => globalThis.window.piApp!.listThreadMenuItems(target),
      target,
    );
    expect(items).toHaveLength(1);
    const composer = window.getByTestId("composer");
    await composer.fill("/remove-menu ");
    await composer.press("Enter");
    await expect
      .poll(() =>
        window.evaluate((target) => globalThis.window.piApp!.listThreadMenuItems(target), target),
      )
      .toEqual([]);
    const result = await window.evaluate(
      ({ target, id }) => globalThis.window.piApp!.runThreadMenuItem(target, id),
      {
        target,
        id: items[0]!.id,
      },
    );
    expect(result.lastError).toContain("no longer available");
    await expect(window.locator(".chat-header__title")).toHaveText("Disposable action");
  } finally {
    await harness.close();
  }
});

test("a missing extension command fails without sending a chat message", async () => {
  const workspacePath = await makeWorkspace("extension-thread-menu-missing-command");
  await writeProjectExtension(workspacePath, "thread-menu.ts", extensionSource);
  const harness = await launchDesktop(await makeUserDataDir(), {
    initialWorkspaces: [workspacePath],
    testMode: "background",
  });
  try {
    const window = await harness.firstWindow();
    await createNamedThread(window, "Missing command");
    const row = window.locator(".session-row", { hasText: "Missing command" }).first();
    await row.click({ button: "right" });
    await row.getByRole("menu").getByRole("button", { name: "Name with extension" }).click();
    await expect
      .poll(async () => (await getDesktopState(window)).lastError)
      .toContain("extension command");
    await expect(window.locator(".timeline")).not.toContainText("/name-ai");
    await expect(window.locator(".chat-header__title")).toHaveText("Missing command");
  } finally {
    await harness.close();
  }
});

test("no extension means no contributed menu action", async () => {
  const workspacePath = await makeWorkspace("no-thread-menu-extension");
  const harness = await launchDesktop(await makeUserDataDir(), {
    initialWorkspaces: [workspacePath],
    testMode: "background",
  });
  try {
    const window = await harness.firstWindow();
    await createNamedThread(window, "Ordinary thread");
    const state = await getDesktopState(window);
    const target = { workspaceId: state.selectedWorkspaceId, sessionId: state.selectedSessionId };
    expect(
      await window.evaluate(
        (target) => globalThis.window.piApp!.listThreadMenuItems(target),
        target,
      ),
    ).toEqual([]);
    const row = window.locator(".session-row", { hasText: "Ordinary thread" }).first();
    await row.click({ button: "right" });
    await expect(
      row.getByRole("menu").getByRole("button", { name: "Auto-rename thread" }),
    ).toHaveCount(0);
  } finally {
    await harness.close();
  }
});
