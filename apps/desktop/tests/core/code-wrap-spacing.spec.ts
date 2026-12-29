import { expect, test } from "@playwright/test";
import {
  launchDesktop,
  makeUserDataDir,
  makeWorkspace,
  waitForWorkspaceByPath,
} from "../helpers/electron-app";

test("wrapped code block top spacing", async () => {
  test.setTimeout(60_000);
  const userDataDir = await makeUserDataDir();
  const workspacePath = await makeWorkspace("code-wrap-spacing-workspace");
  const harness = await launchDesktop(userDataDir, {
    initialWorkspaces: [workspacePath],
    testMode: "background",
  });
  try {
    const window = await harness.firstWindow();
    await waitForWorkspaceByPath(window, workspacePath);
    await window
      .getByRole("complementary")
      .getByRole("button", { name: "New thread", exact: true })
      .click();
    const prompt = window.getByLabel("New thread prompt");
    await prompt.fill(
      [
        "```text",
        "Результат: правка в `flow-sandbox/GameDesign/TZ.md` подтверждена — референс No Man's Sky и путь к локальным референсам присутствуют, все 6 референсных файлов на месте.",
        "```",
      ].join("\n"),
    );
    await window.getByRole("button", { name: "Start thread" }).click();
    const codeBlock = window.locator(".message-code").last();
    await expect(codeBlock).toBeVisible({ timeout: 15_000 });
    await codeBlock.getByTestId("code-wrap-toggle").click();
    const metrics = await codeBlock.evaluate((element) => {
      const toolbar = element.querySelector<HTMLElement>(".message-code__toolbar")!;
      const pre = element.querySelector<HTMLElement>("pre")!;
      const code = pre.querySelector<HTMLElement>("code")!;
      const range = document.createRange();
      range.selectNodeContents(code);
      const textRect = range.getBoundingClientRect();
      const preRect = pre.getBoundingClientRect();
      const toolbarRect = toolbar.getBoundingClientRect();
      return {
        blockHeight: element.getBoundingClientRect().height,
        toolbarBottom: toolbarRect.bottom,
        preTop: preRect.top,
        textTop: textRect.top,
        gapToolbarToText: textRect.top - toolbarRect.bottom,
        paddingTop: getComputedStyle(pre).paddingTop,
        paddingBottom: getComputedStyle(pre).paddingBottom,
        codeHeight: code.getBoundingClientRect().height,
        preHeight: preRect.height,
      };
    });
    expect(metrics.textTop).toBeGreaterThan(metrics.toolbarBottom);
    expect(metrics.gapToolbarToText).toBeLessThanOrEqual(10);
    expect(metrics.paddingTop).toBe("6px");
    expect(metrics.paddingBottom).toBe("10px");
    expect(metrics.codeHeight).toBeGreaterThan(40);
  } finally {
    await harness.close();
  }
});
