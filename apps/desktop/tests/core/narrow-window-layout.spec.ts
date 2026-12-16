import { expect, test, type Locator, type Page } from "@playwright/test";
import {
  createNamedThread,
  desktopShortcut,
  launchDesktop,
  makeUserDataDir,
  makeWorkspace,
  selectSidePanel,
  type DesktopHarness,
} from "../helpers/electron-app";

interface OverflowScan {
  readonly viewportWidth: number;
  readonly documentScrollWidth: number;
  readonly offenders: readonly {
    readonly tag: string;
    readonly cls: string;
    readonly left: number;
    readonly right: number;
  }[];
}

/**
 * Resizes the main BrowserWindow so the web contents are exactly `width` wide —
 * the phone-like width the renderer's narrow-window media queries respond to.
 */
async function setContentSize(harness: DesktopHarness, width: number, height: number) {
  await harness.electronApp.evaluate(
    ({ BrowserWindow }, size) => {
      const win = BrowserWindow.getAllWindows().find((candidate) => !candidate.isDestroyed());
      win?.setContentSize(size.width, size.height);
    },
    { width, height },
  );
}

async function nextFrame(window: Page) {
  await window.evaluate(
    () =>
      new Promise<void>((resolve) => {
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
      }),
  );
}

/**
 * Elements poking beyond the viewport that are not inside a horizontal scroll
 * or clip container. Clipped content stays inside its ancestor, so it cannot
 * push the page wide; raw rects there are false positives.
 */
async function scanHorizontalOverflow(window: Page): Promise<OverflowScan> {
  return window.evaluate(() => {
    const doc = document.documentElement;
    const viewportWidth = doc.clientWidth;
    const offenders: { tag: string; cls: string; left: number; right: number }[] = [];
    const containedByAncestor = (start: Element | null): boolean => {
      for (
        let node = start?.parentElement;
        node && node !== document.body;
        node = node.parentElement
      ) {
        const style = getComputedStyle(node);
        if (/(auto|scroll|hidden|clip)/.test(style.overflowX)) return true;
      }
      return false;
    };
    for (const el of Array.from(document.querySelectorAll("body *"))) {
      const style = getComputedStyle(el);
      if (style.display === "none" || style.visibility === "hidden") continue;
      const rect = el.getBoundingClientRect();
      if (rect.width < 1 || rect.height < 1) continue;
      if (rect.right <= viewportWidth + 1 && rect.left >= -1) continue;
      if (containedByAncestor(el)) continue;
      offenders.push({
        tag: el.tagName.toLowerCase(),
        cls: typeof el.className === "string" ? el.className.slice(0, 80) : "",
        left: Math.round(rect.left),
        right: Math.round(rect.right),
      });
      if (offenders.length >= 12) break;
    }
    return {
      viewportWidth,
      documentScrollWidth: doc.scrollWidth,
      offenders,
    };
  });
}

/** Menus must sit inside the viewport and keep their items on one line. */
async function expectMenuContained(window: Page, menu: Locator, label: string) {
  const box = await menu.boundingBox();
  expect(box, `${label} renders`).not.toBeNull();
  const viewportWidth = await window.evaluate(() => document.documentElement.clientWidth);
  expect(box!.x, `${label} left edge stays inside`).toBeGreaterThanOrEqual(-1);
  expect(
    box!.x + box!.width,
    `${label} right edge stays inside ${viewportWidth}px viewport`,
  ).toBeLessThanOrEqual(viewportWidth + 1);
  const itemHeights = await menu
    .locator("button")
    .evaluateAll((buttons) => buttons.map((button) => button.getBoundingClientRect().height));
  for (const height of itemHeights) {
    expect(
      height,
      `${label} items stay single-line (height ${height}px suggests wrapped text)`,
    ).toBeLessThanOrEqual(44);
  }
}

test("scheduled task menus stay usable at narrow width", async () => {
  test.setTimeout(120_000);
  const userDataDir = await makeUserDataDir();
  const workspacePath = await makeWorkspace("narrow-scheduled-menus");
  const harness = await launchDesktop(userDataDir, {
    initialWorkspaces: [workspacePath],
    testMode: "background",
  });
  try {
    const window = await harness.firstWindow();

    // Create the task at desktop width, where every control is docked and clickable.
    await window.getByTestId("sidebar-scheduled").click();
    await expect(window.getByTestId("scheduled-tasks-view")).toBeVisible();
    await window.getByTestId("scheduled-task-create").click();
    await window.getByTestId("scheduled-task-setup-manually").click();
    await expect(window.getByTestId("scheduled-task-editor")).toBeVisible();
    await window.getByTestId("scheduled-task-title").fill("Narrow probe");
    await window.getByTestId("scheduled-task-instruction").fill("Check narrow layout");
    await window.getByTestId("scheduled-task-save").click();
    await expect(window.getByTestId("scheduled-task-row")).toContainText("Narrow probe");

    // Then shrink to the phone-like width. The sidebar turns into a drawer below
    // 760px whose backdrop covers the main surface, so close it before clicking.
    await setContentSize(harness, 375, 812);
    await nextFrame(window);
    await window.getByTestId("sidebar-toggle").click();
    await expect(window.getByTestId("sidebar-drawer-backdrop")).toHaveCount(0);

    await window.getByTestId("scheduled-task-create").click();
    await expectMenuContained(window, window.locator(".scheduled-create__menu"), "Create menu");
    await window.getByTestId("scheduled-task-create").click();

    await window.getByRole("button", { name: "Actions for Narrow probe" }).click();
    await expectMenuContained(
      window,
      window.locator(".scheduled-task-row__menu"),
      "Task actions menu",
    );
  } finally {
    await harness.close();
  }
});

test("primary surfaces do not overflow horizontally at narrow width", async () => {
  test.setTimeout(120_000);
  const userDataDir = await makeUserDataDir();
  const workspacePath = await makeWorkspace("narrow-primary-surfaces");
  const harness = await launchDesktop(userDataDir, {
    initialWorkspaces: [workspacePath],
    testMode: "background",
  });
  try {
    const window = await harness.firstWindow();

    // Create the thread at desktop width first: below 760px the sidebar is a
    // drawer and the session-row selectors the helper waits for are hidden.
    await createNamedThread(window, "Narrow surface probe");
    await expect(window.getByTestId("transcript")).toBeVisible();

    await setContentSize(harness, 375, 812);
    await nextFrame(window);
    // The drawer opens over the main surface on resize; scan the surface itself.
    await window.getByTestId("sidebar-toggle").click();
    await expect(window.getByTestId("sidebar-drawer-backdrop")).toHaveCount(0);

    const threadsScan = await scanHorizontalOverflow(window);
    expect(threadsScan.offenders, `threads view offenders: ${JSON.stringify(threadsScan)}`).toEqual(
      [],
    );
    expect(threadsScan.documentScrollWidth).toBeLessThanOrEqual(threadsScan.viewportWidth + 1);

    // New-thread surface, opened from the drawer (which dismisses itself).
    await window.getByTestId("sidebar-toggle").click();
    await window.locator(".sidebar").getByRole("button", { name: "New thread" }).first().click();
    await expect(window.getByTestId("new-thread-composer")).toBeVisible();
    const newThreadScan = await scanHorizontalOverflow(window);
    expect(
      newThreadScan.offenders,
      `new-thread offenders: ${JSON.stringify(newThreadScan)}`,
    ).toEqual([]);
    expect(newThreadScan.documentScrollWidth).toBeLessThanOrEqual(newThreadScan.viewportWidth + 1);

    await window.keyboard.press(desktopShortcut("1"));
    await expect(window.locator(".chat-header__title")).toContainText("Narrow surface probe");

    await window.keyboard.press(desktopShortcut(","));
    await expect(window.getByTestId("settings-surface")).toBeVisible();
    const settingsScan = await scanHorizontalOverflow(window);
    expect(settingsScan.offenders, `settings offenders: ${JSON.stringify(settingsScan)}`).toEqual(
      [],
    );
    expect(settingsScan.documentScrollWidth).toBeLessThanOrEqual(settingsScan.viewportWidth + 1);
    await window.keyboard.press("Escape");

    // Desktop width sanity: the same surfaces must still fit.
    await setContentSize(harness, 1280, 800);
    await nextFrame(window);
    const desktopScan = await scanHorizontalOverflow(window);
    expect(desktopScan.offenders, `desktop offenders: ${JSON.stringify(desktopScan)}`).toEqual([]);
  } finally {
    await harness.close();
  }
});

test("files workbench keeps a usable editor at narrow width", async () => {
  test.setTimeout(120_000);
  const userDataDir = await makeUserDataDir();
  const workspacePath = await makeWorkspace("narrow-files-workbench");
  const harness = await launchDesktop(userDataDir, {
    initialWorkspaces: [workspacePath],
    testMode: "background",
  });
  try {
    const window = await harness.firstWindow();
    await createNamedThread(window, "Narrow files probe");
    await expect(window.getByTestId("transcript")).toBeVisible();

    await setContentSize(harness, 375, 812);
    await nextFrame(window);
    await window.getByTestId("sidebar-toggle").click();
    await expect(window.getByTestId("sidebar-drawer-backdrop")).toHaveCount(0);

    await selectSidePanel(window, "Files");
    await expect(window.getByTestId("file-workbench")).toBeVisible();
    const editor = window.getByTestId("file-editor");
    const explorer = window.getByTestId("file-explorer");
    await expect(editor).toBeVisible();
    await expect(explorer).toBeVisible();

    const editorBox = await editor.boundingBox();
    const explorerBox = await explorer.boundingBox();
    expect(editorBox, "editor pane renders").not.toBeNull();
    expect(explorerBox, "explorer pane renders").not.toBeNull();
    expect(
      editorBox!.width,
      `editor keeps a usable width (got ${Math.round(editorBox!.width)}px)`,
    ).toBeGreaterThanOrEqual(180);
    expect(
      explorerBox!.width,
      `explorer stays readable (got ${Math.round(explorerBox!.width)}px)`,
    ).toBeGreaterThanOrEqual(140);
    const viewportWidth = await window.evaluate(() => document.documentElement.clientWidth);
    expect(
      explorerBox!.x + explorerBox!.width,
      `explorer right edge stays inside ${viewportWidth}px viewport`,
    ).toBeLessThanOrEqual(viewportWidth + 1);

    const scan = await scanHorizontalOverflow(window);
    expect(scan.offenders, `files workbench offenders: ${JSON.stringify(scan)}`).toEqual([]);
  } finally {
    await harness.close();
  }
});
