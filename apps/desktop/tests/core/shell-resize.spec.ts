import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import {
  createNamedThread,
  getDesktopState,
  launchDesktop,
  makeUserDataDir,
  makeWorkspace,
  seedAgentDir,
  seedPiHistorySession,
  setElectronWindowSize,
  waitForSelectedSessionReady,
  waitForWorkspaceByPath,
} from "../helpers/electron-app";
import { appendMessagesToSessionFile, sessionFilePathFromCatalog } from "../helpers/session-file";

const WINDOW_WIDTH = 1500;
const WINDOW_HEIGHT = 950;
const SIDEBAR_WIDTH_KEY = "pi-gui:shell-sidebar-width:v1";
const CONTEXT_RAIL_WIDTH_KEY = "pi-gui:shell-context-rail-width:v1";
const PI_HISTORY_HEIGHT_KEY = "pi-gui:pi-history-height:v1";
const PI_HISTORY_HEIGHT_MIN = 120;

async function dragResizer(window: Page, testId: string, deltaX: number): Promise<void> {
  const box = await window.getByTestId(testId).boundingBox();
  if (!box) {
    throw new Error(`${testId} was not on screen`);
  }
  const startX = box.x + box.width / 2;
  const y = box.y + 200;
  await window.mouse.move(startX, y);
  await window.mouse.down();
  await window.mouse.move(startX + deltaX, y, { steps: 8 });
  await window.mouse.up();
}

interface ColumnWidths {
  readonly rail: number;
  readonly sidebar: number;
}

async function readColumnWidths(window: Page): Promise<ColumnWidths> {
  return window.evaluate(() => {
    const widthOf = (selector: string): number => {
      const element = document.querySelector<HTMLElement>(selector);
      return element ? Math.round(element.getBoundingClientRect().width) : 0;
    };
    return {
      rail: widthOf(".timeline-context-rail"),
      sidebar: widthOf(".sidebar"),
    };
  });
}

async function readPersistedWidth(window: Page, key: string): Promise<number> {
  return window.evaluate(
    (storageKey) => Number.parseInt(localStorage.getItem(storageKey) ?? "", 10),
    key,
  );
}

async function dragRowResizer(window: Page, testId: string, deltaY: number): Promise<void> {
  const box = await window.getByTestId(testId).boundingBox();
  if (!box) {
    throw new Error(`${testId} was not on screen`);
  }
  const x = box.x + box.width / 2;
  const startY = box.y + box.height / 2;
  await window.mouse.move(x, startY);
  await window.mouse.down();
  await window.mouse.move(x, startY + deltaY, { steps: 8 });
  await window.mouse.up();
}

async function readElementHeight(window: Page, testId: string): Promise<number> {
  const box = await window.getByTestId(testId).boundingBox();
  return box ? Math.round(box.height) : 0;
}

test("resizes both shell sidebars by dragging and remembers the widths", async () => {
  test.setTimeout(120_000);
  const userDataDir = await makeUserDataDir();
  const workspacePath = await makeWorkspace("shell-resize-workspace");

  const firstRun = await launchDesktop(userDataDir, {
    initialWorkspaces: [workspacePath],
    testMode: "background",
  });

  let workspaceId = "";
  let sessionId = "";
  try {
    const window = await firstRun.firstWindow();
    await createNamedThread(window, "Resize host session");
    const state = await getDesktopState(window);
    workspaceId = state.selectedWorkspaceId;
    sessionId = state.selectedSessionId;
    await waitForSelectedSessionReady(window, { workspaceId, sessionId });
  } finally {
    await firstRun.close();
  }

  // Two prompts are enough for the prompts rail to render.
  const sessionFilePath = await sessionFilePathFromCatalog(userDataDir, { workspaceId, sessionId });
  await appendMessagesToSessionFile(sessionFilePath, [
    { role: "user", text: "First prompt" },
    { role: "assistant", text: "First answer" },
    { role: "user", text: "Second prompt" },
    { role: "assistant", text: "Second answer" },
  ]);

  let harness = await launchDesktop(userDataDir, { testMode: "background" });
  let expectedSidebarWidth = 0;
  let expectedRailWidth = 0;
  try {
    const window = await harness.firstWindow();
    await setElectronWindowSize(harness, window, WINDOW_WIDTH, WINDOW_HEIGHT);
    await waitForWorkspaceByPath(window, workspacePath);
    await waitForSelectedSessionReady(window, { workspaceId, sessionId });
    await expect(window.getByTestId("timeline-context-rail")).toBeVisible({ timeout: 15_000 });

    const initial = await readColumnWidths(window);
    expect(initial.sidebar).toBeGreaterThan(0);
    expect(initial.rail).toBeGreaterThan(0);

    // Dragging the sidebar divider right widens the sidebar.
    await dragResizer(window, "sidebar-resizer", 90);
    await expect
      .poll(async () => (await readColumnWidths(window)).sidebar)
      .toBeGreaterThanOrEqual(initial.sidebar + 80);
    const widenedSidebar = (await readColumnWidths(window)).sidebar;
    expect(widenedSidebar).toBeLessThanOrEqual(initial.sidebar + 100);
    expect(await readPersistedWidth(window, SIDEBAR_WIDTH_KEY)).toBe(widenedSidebar);

    // Keyboard adjustments step by a fixed amount and persist as well.
    await window.getByTestId("sidebar-resizer").focus();
    await window.keyboard.press("ArrowLeft");
    await expect
      .poll(async () => (await readColumnWidths(window)).sidebar)
      .toBeLessThanOrEqual(widenedSidebar - 7);
    expectedSidebarWidth = (await readColumnWidths(window)).sidebar;
    expect(await readPersistedWidth(window, SIDEBAR_WIDTH_KEY)).toBe(expectedSidebarWidth);

    // Dragging the rail divider left widens the prompts panel.
    await dragResizer(window, "context-rail-resizer", -70);
    await expect
      .poll(async () => (await readColumnWidths(window)).rail)
      .toBeGreaterThanOrEqual(initial.rail + 60);
    expectedRailWidth = (await readColumnWidths(window)).rail;
    expect(await readPersistedWidth(window, CONTEXT_RAIL_WIDTH_KEY)).toBe(expectedRailWidth);

    // A wild drag is clamped into the supported range.
    await dragResizer(window, "context-rail-resizer", 4000);
    await expect.poll(async () => (await readColumnWidths(window)).rail).toBe(160);
    expectedRailWidth = 160;
  } finally {
    await harness.close();
  }

  // Both widths survive a restart.
  harness = await launchDesktop(userDataDir, { testMode: "background" });
  try {
    const window = await harness.firstWindow();
    await setElectronWindowSize(harness, window, WINDOW_WIDTH, WINDOW_HEIGHT);
    await waitForWorkspaceByPath(window, workspacePath);
    await waitForSelectedSessionReady(window, { workspaceId, sessionId });
    await expect(window.getByTestId("timeline-context-rail")).toBeVisible({ timeout: 15_000 });

    const restored = await readColumnWidths(window);
    expect(Math.abs(restored.sidebar - expectedSidebarWidth)).toBeLessThanOrEqual(1);
    expect(Math.abs(restored.rail - expectedRailWidth)).toBeLessThanOrEqual(1);
  } finally {
    await harness.close();
  }
});

test("resizes the pi history section by dragging and remembers the height", async () => {
  test.setTimeout(120_000);
  const userDataDir = await makeUserDataDir();
  const agentDir = join(userDataDir, "agent");
  await seedAgentDir(agentDir);
  const projectPath = await makeWorkspace("pi-history-resize");
  await seedPiHistorySession(agentDir, projectPath);

  let harness = await launchDesktop(userDataDir, { agentDir, testMode: "background" });
  let expectedHeight = 0;

  try {
    const window = await harness.firstWindow();
    await setElectronWindowSize(harness, window, WINDOW_WIDTH, WINDOW_HEIGHT);

    const history = window.getByTestId("pi-history");
    await expect(history.locator(".pi-history__count")).toHaveText("1", { timeout: 15_000 });
    await history.locator(".pi-history__toggle").click();

    const handle = window.getByTestId("pi-history-resizer");
    await expect(handle).toBeVisible();
    const maxHeight = await handle.evaluate((element) =>
      Number(element.getAttribute("aria-valuemax")),
    );
    expect(maxHeight).toBeGreaterThan(PI_HISTORY_HEIGHT_MIN);

    const initialHeight = await readElementHeight(window, "pi-history-list");
    expect(initialHeight).toBeGreaterThan(0);

    // Dragging the divider up grows the list.
    await dragRowResizer(window, "pi-history-resizer", -80);
    await expect
      .poll(() => readElementHeight(window, "pi-history-list"))
      .toBeGreaterThanOrEqual(initialHeight + 70);
    expectedHeight = await readElementHeight(window, "pi-history-list");
    expect(await readPersistedWidth(window, PI_HISTORY_HEIGHT_KEY)).toBe(expectedHeight);

    // Keyboard adjustments step by a fixed amount and persist as well.
    await handle.focus();
    await window.keyboard.press("ArrowDown");
    await expect
      .poll(() => readElementHeight(window, "pi-history-list"))
      .toBeLessThanOrEqual(expectedHeight - 7);
    expectedHeight = await readElementHeight(window, "pi-history-list");
    expect(await readPersistedWidth(window, PI_HISTORY_HEIGHT_KEY)).toBe(expectedHeight);

    // An oversized drag stops at the viewport-aware maximum...
    await dragRowResizer(window, "pi-history-resizer", -4000);
    await expect.poll(() => readElementHeight(window, "pi-history-list")).toBe(maxHeight);

    // ...and the other way at the minimum.
    await dragRowResizer(window, "pi-history-resizer", 4000);
    await expect.poll(() => readElementHeight(window, "pi-history-list")).toBe(
      PI_HISTORY_HEIGHT_MIN,
    );
    expectedHeight = PI_HISTORY_HEIGHT_MIN;
  } finally {
    await harness.close();
  }

  // The height survives a restart.
  harness = await launchDesktop(userDataDir, { agentDir, testMode: "background" });
  try {
    const window = await harness.firstWindow();
    await setElectronWindowSize(harness, window, WINDOW_WIDTH, WINDOW_HEIGHT);
    await window.getByTestId("pi-history").locator(".pi-history__toggle").click();
    await expect.poll(() => readElementHeight(window, "pi-history-list")).toBe(expectedHeight);
  } finally {
    await harness.close();
  }
});
