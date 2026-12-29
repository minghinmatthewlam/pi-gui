import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import {
  launchDesktop,
  makeUserDataDir,
  makeWorkspace,
  seedAgentDir,
  seedNamedTextSessionFixture,
  selectSession,
  TINY_PNG_BASE64,
  type DesktopHarness,
} from "../helpers/electron-app";

const SESSION_TITLE = "Rich media proof";

const ASSISTANT_RESPONSE = [
  "## UI mockup",
  "",
  '![Generated UI](assets/ui.png "Generated UI")',
  "![Missing](assets/missing.png)",
  "![Remote](https://example.com/remote.png)",
  "",
  "See [app source](src/app.ts:2), [image file](assets/ui.png), [docs](https://example.com/docs), and `assets/ui.png`.",
  "",
  "```html preview",
  "<!doctype html>",
  "<html>",
  "<head><style>body{font-family:sans-serif}</style></head>",
  "<body>",
  "  <button id=\"preview-btn\" onclick=\"document.getElementById('preview-out').textContent='clicked'\">Click</button>",
  '  <p id="preview-out">initial</p>',
  '  <a id="preview-file-link" href="src/app.ts:3">Open file</a>',
  '  <a id="preview-web-link" href="https://example.com/ref">External</a>',
  "  <script>",
  '    document.body.dataset.scriptRan = "yes";',
  '    let isolated = "no";',
  '    try { void window.parent.document.body; } catch { isolated = "yes"; }',
  "    document.body.dataset.isolated = isolated;",
  '    document.body.dataset.appApi = typeof window.require === "undefined" && typeof window.piApp === "undefined" ? "none" : "leaked";',
  "  </script>",
  "</body>",
  "</html>",
  "```",
  "",
  "```svg preview",
  '<svg xmlns="http://www.w3.org/2000/svg" width="120" height="60">',
  '  <rect id="mock-rect" width="120" height="60" fill="#4c8dff"/>',
  '  <script>document.getElementById("mock-rect").setAttribute("data-script-ran", "yes");</script>',
  "</svg>",
  "```",
].join("\n");

async function captureOpenedExternalUrls(
  harness: DesktopHarness,
): Promise<() => Promise<readonly string[]>> {
  await harness.electronApp.evaluate(({ shell }) => {
    const globals = globalThis as typeof globalThis & { __piGuiOpenedExternalUrls?: string[] };
    globals.__piGuiOpenedExternalUrls = [];
    shell.openExternal = async (url: string) => {
      globals.__piGuiOpenedExternalUrls?.push(url);
    };
  });
  return () =>
    harness.electronApp.evaluate(
      () =>
        (globalThis as typeof globalThis & { __piGuiOpenedExternalUrls?: string[] })
          .__piGuiOpenedExternalUrls ?? [],
    );
}

test("assistant markdown renders workspace images and sandboxed previews without references", async () => {
  test.setTimeout(120_000);
  const userDataDir = await makeUserDataDir();
  const agentDir = join(userDataDir, "agent");
  const workspacePath = await makeWorkspace("rich-markdown-render");
  await mkdir(join(workspacePath, "assets"), { recursive: true });
  await mkdir(join(workspacePath, "src"), { recursive: true });
  await writeFile(join(workspacePath, "assets", "ui.png"), Buffer.from(TINY_PNG_BASE64, "base64"));
  await writeFile(
    join(workspacePath, "src", "app.ts"),
    "line one\nexport const marker = 'marker second line';\n// marker third line\n",
    "utf8",
  );
  await seedAgentDir(agentDir);
  await seedNamedTextSessionFixture(agentDir, workspacePath, {
    title: SESSION_TITLE,
    userText: "Show the generated UI mockup",
    assistantText: ASSISTANT_RESPONSE,
  });

  const harness = await launchDesktop(userDataDir, {
    agentDir,
    initialWorkspaces: [workspacePath],
    testMode: "background",
  });
  try {
    const window = await harness.firstWindow();
    await selectSession(window, SESSION_TITLE);
    const messageRow = window.locator(".timeline-item--assistant", {
      hasText: "UI mockup",
    });
    await expect(messageRow).toBeVisible();

    const inlineImage = messageRow.getByTestId("markdown-image");
    await expect(inlineImage).toBeVisible();
    await expect
      .poll(() =>
        inlineImage.locator("img").evaluate((image: HTMLImageElement) => image.naturalWidth),
      )
      .toBe(1);
    await expect(messageRow.getByTestId("markdown-image-unavailable")).toContainText(
      "assets/missing.png",
    );
    await expect(messageRow.getByTestId("markdown-image-blocked")).toContainText("Remote");
    await expect(messageRow.locator('img[src^="http"]')).toHaveCount(0);

    await inlineImage.click();
    const viewer = window.getByTestId("image-viewer");
    await expect(viewer).toBeVisible();
    await viewer.getByRole("img", { name: "Generated UI" }).waitFor();
    await viewer.getByRole("button", { name: "Close image" }).click();
    await expect(viewer).toHaveCount(0);

    await expect(messageRow.getByTestId("message-references")).toHaveCount(0);

    await messageRow.getByRole("button", { name: "app source" }).click();
    await expect(window.getByTestId("file-workbench")).toBeVisible();
    await expect(window.getByTestId("file-workbench-preview")).toContainText("marker second line");
    await expect(window.locator('[data-testid="file-line-mark"][data-line="2"]')).toContainText(
      "marker second line",
    );

    await messageRow.getByRole("button", { name: "image file" }).click();
    await expect(window.locator(".file-editor__image-preview img")).toHaveAttribute(
      "src",
      /^data:image\/png;base64,/,
    );

    const htmlPreview = messageRow.locator(
      '[data-testid="markdown-preview"][data-preview-kind="html"]',
    );
    const htmlFrame = window.frameLocator('[data-testid="markdown-html-preview"]');
    await expect(messageRow.getByTestId("markdown-html-preview")).toHaveAttribute(
      "sandbox",
      "allow-scripts",
    );
    await expect(htmlFrame.locator("body")).toHaveAttribute("data-script-ran", "yes");
    await expect(htmlFrame.locator("body")).toHaveAttribute("data-isolated", "yes");
    await expect(htmlFrame.locator("body")).toHaveAttribute("data-app-api", "none");
    await htmlFrame.locator("#preview-btn").click();
    await expect(htmlFrame.locator("#preview-out")).toHaveText("clicked");

    const opened = await captureOpenedExternalUrls(harness);
    const appUrl = window.url();
    await htmlFrame.locator("#preview-web-link").click();
    await expect.poll(opened).toEqual(["https://example.com/ref"]);
    expect(window.url()).toBe(appUrl);

    await htmlFrame.locator("#preview-file-link").click();
    await expect(window.getByTestId("file-workbench-preview")).toContainText("marker third line");
    await expect(window.locator('[data-testid="file-line-mark"][data-line="3"]')).toContainText(
      "marker third line",
    );

    await htmlPreview.getByTestId("markdown-preview-toggle").click();
    await expect(htmlPreview.getByTestId("markdown-preview-source")).toContainText("preview-btn");
    await expect(htmlPreview.getByTestId("markdown-html-preview")).toHaveCount(0);
    await htmlPreview.getByTestId("markdown-preview-toggle").click();
    await expect(htmlPreview.getByTestId("markdown-html-preview")).toHaveCount(1);

    const svgFrame = window.frameLocator('[data-testid="markdown-svg-preview"]');
    await expect(svgFrame.locator("#mock-rect")).toHaveAttribute("data-script-ran", "yes");
  } finally {
    await harness.close();
  }
});
