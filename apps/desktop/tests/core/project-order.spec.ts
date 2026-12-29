import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";
import {
  chooseThreadGrouping,
  createSessionViaIpc,
  getDesktopState,
  launchDesktop,
  makeUserDataDir,
  makeWorkspace,
} from "../helpers/electron-app";

/**
 * Projects are dragged by their header and keep their chats. The order is manual and
 * survives a restart; a project added later still shows up at the end.
 */
async function dragProjectOnto(window: Page, sourceId: string, targetId: string): Promise<void> {
  const source = window.locator(
    `.project-group[data-project-id="${sourceId}"] .project-group__name`,
  );
  const target = window.locator(
    `.project-group[data-project-id="${targetId}"] .project-group__head-main`,
  );
  await source.hover();
  const sourceBox = await source.boundingBox();
  const targetBox = await target.boundingBox();
  expect(sourceBox).not.toBeNull();
  expect(targetBox).not.toBeNull();
  if (!sourceBox || !targetBox) return;
  await window.mouse.move(sourceBox.x + sourceBox.width / 2, sourceBox.y + sourceBox.height / 2);
  await window.mouse.down();
  await window.mouse.move(
    sourceBox.x + sourceBox.width / 2,
    sourceBox.y + sourceBox.height / 2 + 12,
    {
      steps: 4,
    },
  );
  await window.mouse.move(targetBox.x + targetBox.width / 2, targetBox.y + 4, { steps: 12 });
  await window.mouse.up();
}

const projectIdsInDom = (window: Page) =>
  window
    .locator(".project-group")
    .evaluateAll((groups) => groups.map((group) => group.getAttribute("data-project-id")));

test("projects can be reordered by dragging and the order survives a restart", async () => {
  const profile = await makeUserDataDir();
  const alpha = await makeWorkspace("drag-alpha");
  const beta = await makeWorkspace("drag-beta");
  let app = await launchDesktop(profile, {
    initialWorkspaces: [alpha, beta],
    testMode: "background",
  });
  try {
    let window = await app.firstWindow();
    await createSessionViaIpc(window, alpha, "Alpha chat");
    await createSessionViaIpc(window, beta, "Beta chat");
    await chooseThreadGrouping(window, "projects");

    const state = await getDesktopState(window);
    expect(state.projects).toHaveLength(2);
    const order = await projectIdsInDom(window);
    expect(order).toHaveLength(2);
    const [first, second] = order;
    expect(first).toBeTruthy();
    expect(second).toBeTruthy();
    if (!first || !second) return;

    await dragProjectOnto(window, second, first);

    await expect
      .poll(async () => (await projectIdsInDom(window))[0], { timeout: 10_000 })
      .toBe(second);
    await expect
      .poll(async () => (await getDesktopState(window)).projectOrder, {
        timeout: 10_000,
      })
      .toEqual([second, first]);

    // The dragged project keeps its chats.
    const movedGroup = window.locator(`.project-group[data-project-id="${second}"]`);
    await expect(movedGroup.locator(".session-row__title")).toContainText(["Beta chat"]);

    await app.close();
    app = await launchDesktop(profile, {
      initialWorkspaces: [alpha, beta],
      testMode: "background",
    });
    window = await app.firstWindow();
    await chooseThreadGrouping(window, "projects");
    await expect
      .poll(async () => await projectIdsInDom(window), { timeout: 20_000 })
      .toEqual([second, first]);
    expect((await getDesktopState(window)).projectOrder).toEqual([second, first]);
  } finally {
    await app.close();
  }
});
