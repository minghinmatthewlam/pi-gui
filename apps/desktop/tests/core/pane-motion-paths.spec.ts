import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import {
  launchDesktop,
  makeUserDataDir,
  makeWorkspace,
  seedAgentDir,
  seedNamedTextSessionFixture,
  selectSession,
} from "../helpers/electron-app";

async function fixture() {
  const profile = await makeUserDataDir();
  const agentDir = join(profile, "agent");
  const workspace = await makeWorkspace("pane-paths");
  await Promise.all(["docs", "sprites", "empty"].map((name) => mkdir(join(workspace, name))));
  await writeFile(join(workspace, "extract_sprites.py"), "print('sprites')\n");
  await writeFile(join(workspace, "docs", "agent-test-fixes.md"), "# Agent fixes\nDetails\n");
  await writeFile(join(workspace, "sprites", "result.txt"), "sprite result\n");
  await seedAgentDir(agentDir, { withOpenAiAuth: false });
  await seedNamedTextSessionFixture(agentDir, workspace, {
    title: "Paths and panes",
    userText: "Show the results",
    assistantText:
      "Script: `extract_sprites.py`. Result: `sprites/`. Found docs/agent-test-fixes.md. [Empty folder](empty/). [Markdown](docs/agent-test-fixes.md). Структурные ассеты (.unity, .prefab, .asset, .meta), логика по prefab/сценам/.cs.",
  });
  const harness = await launchDesktop(profile, {
    agentDir,
    initialWorkspaces: [workspace],
    testMode: "foreground",
  });
  const page = await harness.firstWindow();
  await harness.focusWindow();
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await selectSession(page, "Paths and panes");
  return { harness, page };
}

test("chat opens plain files and folders and Markdown has no source toggle", async ({}, testInfo) => {
  const { harness, page } = await fixture();
  try {
    const assistant = page.locator(".timeline-item--assistant");
    await expect(assistant.getByTestId("workspace-file-link")).toHaveCount(5);
    await assistant.getByRole("button", { name: "extract_sprites.py", exact: true }).click();
    await expect(page.getByTestId("file-workbench-preview")).toContainText("print('sprites')");
    await page.getByRole("button", { name: "Hide code", exact: true }).click();
    await expect(page.getByTestId("file-editor")).toBeHidden();
    await assistant.getByRole("button", { name: "extract_sprites.py", exact: true }).click();
    await expect(page.getByTestId("file-editor")).toBeVisible();
    await assistant.getByRole("button", { name: "sprites/", exact: true }).click();
    await expect(page.locator('[data-directory-path="sprites"]')).toHaveAttribute(
      "aria-expanded",
      "true",
    );
    await expect(
      page.locator('.file-workbench__tree-row[data-file-path="sprites/result.txt"]'),
    ).toBeVisible();
    await assistant.getByRole("button", { name: "Empty folder", exact: true }).click();
    await expect(page.locator('[data-directory-path="empty"]')).toHaveAttribute(
      "aria-expanded",
      "true",
    );
    await assistant.getByRole("button", { name: "docs/agent-test-fixes.md", exact: true }).click();
    await expect(page.locator(".file-editor__markdown")).toContainText("Agent fixes");
    await expect(page.getByRole("button", { name: "View source", exact: true })).toHaveCount(0);
    await assistant.getByRole("button", { name: "Markdown", exact: true }).click();
    await expect(page.locator(".file-editor__markdown")).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath("chat-paths.png") });
  } finally {
    await harness.close();
  }
});

test("narrow side panes slide without squeezing the conversation", async () => {
  const { harness, page } = await fixture();
  try {
    await harness.electronApp.evaluate(({ BrowserWindow }) => {
      const window = BrowserWindow.getAllWindows()[0]!;
      window.setMinimumSize(400, 400);
      window.setContentSize(640, 760);
    });
    await expect.poll(() => page.evaluate(() => window.innerWidth)).toBe(640);
    await expect(page.getByTestId("sidebar-drawer-backdrop")).toBeVisible();
    await page.getByTestId("sidebar-toggle").click();
    expect(await sampleWidth(page, ".sidebar", "x")).toBeGreaterThan(2);
    await expect(page.locator(".sidebar")).toHaveCount(0);
    await page.getByTestId("sidebar-toggle").click();
    expect(await sampleWidth(page, ".sidebar", "x")).toBeGreaterThan(2);
    await page.keyboard.press("Escape");
    await expect(page.locator(".sidebar")).toHaveCount(0);
    await page.getByTestId("toggle-side-panel").click();
    expect(await sampleWidth(page, ".workbench", "x")).toBeGreaterThan(2);
    expect((await page.locator(".main").boundingBox())!.width).toBeGreaterThanOrEqual(639);
  } finally {
    await harness.close();
  }
});

async function sampleWidth(page: Page, selector: string, dimension: "x" | "width") {
  return page.evaluate(
    async ({ selector, dimension }) => {
      const samples: number[] = [];
      for (let frame = 0; frame < 20; frame++) {
        await new Promise(requestAnimationFrame);
        samples.push(document.querySelector(selector)?.getBoundingClientRect()[dimension] ?? 0);
      }
      return new Set(samples.map((value) => Math.round(value))).size;
    },
    { selector, dimension },
  );
}

test("panel animations avoid resizing the transcript on every frame", async () => {
  const { harness, page } = await fixture();
  try {
    await page.getByTestId("sidebar-toggle").click();
    expect(await sampleWidth(page, ".canvas--thread", "width")).toBeLessThanOrEqual(2);
    await expect(page.locator(".sidebar")).toHaveCount(0);
    await page.getByTestId("sidebar-toggle").click();
    expect(await sampleWidth(page, ".canvas--thread", "width")).toBeLessThanOrEqual(2);
    await page.getByTestId("toggle-side-panel").click();
    expect(await sampleWidth(page, ".canvas--thread", "width")).toBeLessThanOrEqual(2);
    await page
      .getByTestId("workbench")
      .getByRole("button", { name: "Toggle side panel", exact: true })
      .click();
    expect(await sampleWidth(page, ".canvas--thread", "width")).toBeLessThanOrEqual(2);
  } finally {
    await harness.close();
  }
});

test("pane drag previews track the pointer and retain the final width after reopening", async () => {
  const { harness, page } = await fixture();
  try {
    await page.getByTestId("topbar").getByTestId("toggle-side-panel").click();
    for (const [label, selector, direction] of [
      ["Side panel width", ".workbench", -1],
      ["Sidebar width", ".sidebar", 1],
    ] as const) {
      const handle = page.getByRole("separator", { name: label, exact: true });
      const pane = page.locator(selector);
      await handle.hover();
      const initial = Math.round((await pane.boundingBox())!.width);
      const bounds = (await handle.boundingBox())!;
      await page.mouse.move(bounds.x + 2, bounds.y + 120);
      await page.mouse.down();
      await page.mouse.move(bounds.x + 2 + direction * 80, bounds.y + 120, { steps: 8 });
      await expect
        .poll(async () => Math.round((await pane.boundingBox())!.width))
        .toBe(initial + 80);
      await page.mouse.up();
      const toggle =
        label === "Sidebar width"
          ? page.getByTestId("sidebar-toggle")
          : pane.getByTestId("toggle-side-panel");
      await toggle.click();
      await expect(pane).toHaveCount(0);
      await (
        label === "Sidebar width"
          ? page.getByTestId("sidebar-toggle")
          : page.getByTestId("topbar").getByTestId("toggle-side-panel")
      ).click();
      await expect
        .poll(async () => Math.round((await pane.boundingBox())!.width))
        .toBe(initial + 80);
    }
  } finally {
    await harness.close();
  }
});

test("both side panes animate opening and closing and respect reduced motion", async () => {
  const { harness, page } = await fixture();
  try {
    await page.getByTestId("sidebar-toggle").click();
    expect(await sampleWidth(page, ".sidebar", "x")).toBeGreaterThan(2);
    await expect(page.locator(".sidebar")).toHaveCount(0);
    await page.getByTestId("sidebar-toggle").click();
    expect(await sampleWidth(page, ".sidebar", "x")).toBeGreaterThan(2);
    await expect(page.locator(".sidebar")).toBeVisible();
    await page.getByTestId("toggle-side-panel").click();
    expect(await sampleWidth(page, ".workbench", "x")).toBeGreaterThan(2);
    await page
      .getByTestId("workbench")
      .getByRole("button", { name: "Toggle side panel", exact: true })
      .click();
    expect(await sampleWidth(page, ".workbench", "x")).toBeGreaterThan(2);
    await expect(page.getByTestId("workbench")).toHaveCount(0);
    await page.emulateMedia({ reducedMotion: "reduce" });
    for (const selector of [".shell", ".main", ".sidebar"]) {
      expect(
        await page
          .locator(selector)
          .evaluate((element) => parseFloat(getComputedStyle(element).transitionDuration)),
      ).toBeLessThan(0.001);
    }
  } finally {
    await harness.close();
  }
});
