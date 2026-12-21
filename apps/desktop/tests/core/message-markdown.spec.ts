import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import {
  createNamedThread,
  getDesktopState,
  launchDesktop,
  makeUserDataDir,
  makeWorkspace,
  waitForWorkspaceByPath,
} from "../helpers/electron-app";
import { appendMessagesToSessionFile, sessionFilePathFromCatalog } from "../helpers/session-file";

const markdownResponse = [
  "## Markdown rendering proof",
  "",
  "Assistant responses should render **strong text**, *emphasis*, and `inline code`.",
  "",
  "- First bullet",
  "- Second bullet",
  "",
  "1. First numbered item",
  "2. Second numbered item",
  "",
  "```ts",
  'const rendered: string = "markdown";',
  "```",
  "",
  "Open the [issue](https://github.com/minghinmatthewlam/pi-gui/issues/19).",
].join("\n");

const tableResponse = [
  "## Table layout proof",
  "",
  "| Key | Value |",
  "| --- | --- |",
  "| Status | Ready |",
  "",
  "| Package | Platform | Architecture | Artifact | Checksum | Distribution channel |",
  "| --- | --- | --- | --- | --- | --- |",
  `| desktop | macOS | arm64 | ${"pi-gui-release-artifact-".repeat(4)}.dmg | ${"abcdef0123456789".repeat(4)} | GitHub prerelease with automatic updates |`,
].join("\n");

test("renders markdown formatting in assistant responses", async () => {
  test.setTimeout(60_000);
  const userDataDir = await makeUserDataDir();
  const proofDir = process.env.PI_APP_MARKDOWN_RENDERING_PROOF_DIR?.trim();
  if (proofDir) {
    await mkdir(proofDir, { recursive: true });
  }
  const workspacePath = await makeWorkspace("message-markdown-workspace");
  const firstRun = await launchDesktop(userDataDir, {
    initialWorkspaces: [workspacePath],
    testMode: "background",
  });

  let workspaceId = "";
  let sessionId = "";
  try {
    const window = await firstRun.firstWindow();
    await waitForWorkspaceByPath(window, workspacePath);
    await createNamedThread(window, "Markdown proof thread");
    const state = await getDesktopState(window);
    workspaceId = state.selectedWorkspaceId;
    sessionId = state.selectedSessionId;
    expect(workspaceId).toBeTruthy();
    expect(sessionId).toBeTruthy();
  } finally {
    await firstRun.close();
  }

  const sessionFilePath = await sessionFilePathFromCatalog(userDataDir, { workspaceId, sessionId });
  await appendMessagesToSessionFile(sessionFilePath, [
    { role: "user", text: "Return the verification report." },
    { role: "assistant", text: markdownResponse },
  ]);

  const secondRun = await launchDesktop(userDataDir, { testMode: "background" });
  try {
    const window = await secondRun.firstWindow();
    await waitForWorkspaceByPath(window, workspacePath);

    const messageRow = window.locator(".timeline-item--assistant", {
      hasText: "Markdown rendering proof",
    });
    await expect(messageRow).toBeVisible();
    await expect(
      messageRow.getByRole("heading", { level: 2, name: "Markdown rendering proof" }),
    ).toBeVisible();
    await expect(messageRow.locator("strong")).toHaveText("strong text");
    await expect(messageRow.locator("em")).toHaveText("emphasis");
    await expect(messageRow.locator(":not(pre) > code")).toHaveText("inline code");
    await expect(messageRow.locator("ul > li")).toHaveText(["First bullet", "Second bullet"]);
    await expect(messageRow.locator("ol > li")).toHaveText([
      "First numbered item",
      "Second numbered item",
    ]);
    await expect(messageRow.locator("pre code")).toContainText(
      'const rendered: string = "markdown";',
    );

    const issueLink = messageRow.getByRole("link", { name: "issue" });
    await expect(issueLink).toHaveAttribute(
      "href",
      "https://github.com/minghinmatthewlam/pi-gui/issues/19",
    );
    await expect(messageRow).not.toContainText("## Markdown rendering proof");
    await expect(messageRow).not.toContainText("```ts");

    if (proofDir) {
      await window.screenshot({
        path: join(proofDir, "assistant-markdown-rendering.png"),
        fullPage: true,
      });
    }
  } finally {
    await secondRun.close();
  }
});

test("keeps compact GFM tables content-sized and scrolls wide tables locally", async () => {
  test.setTimeout(60_000);
  const userDataDir = await makeUserDataDir();
  const workspacePath = await makeWorkspace("message-markdown-tables-workspace");
  const firstRun = await launchDesktop(userDataDir, {
    initialWorkspaces: [workspacePath],
    testMode: "background",
  });

  let workspaceId = "";
  let sessionId = "";
  try {
    const window = await firstRun.firstWindow();
    await waitForWorkspaceByPath(window, workspacePath);
    await createNamedThread(window, "Markdown table proof thread");
    const state = await getDesktopState(window);
    workspaceId = state.selectedWorkspaceId;
    sessionId = state.selectedSessionId;
  } finally {
    await firstRun.close();
  }

  const sessionFilePath = await sessionFilePathFromCatalog(userDataDir, { workspaceId, sessionId });
  await appendMessagesToSessionFile(sessionFilePath, [
    { role: "user", text: "Return tables with compact and wide content." },
    { role: "assistant", text: tableResponse },
  ]);

  const secondRun = await launchDesktop(userDataDir, { testMode: "background" });
  try {
    const window = await secondRun.firstWindow();
    await waitForWorkspaceByPath(window, workspacePath);

    const messageRow = window.locator(".timeline-item--assistant", {
      hasText: "Table layout proof",
    });
    await expect(messageRow).toBeVisible();
    const tableScrollers = messageRow.locator(".message__table-scroll");
    await expect(tableScrollers).toHaveCount(2);

    await expect
      .poll(() =>
        messageRow.evaluate((element) => {
          const content = element.querySelector<HTMLElement>(".message__content");
          const transcript = document.querySelector<HTMLElement>('[data-testid="transcript"]');
          const scrollers = element.querySelectorAll<HTMLElement>(".message__table-scroll");
          if (!content || !transcript || scrollers.length !== 2) {
            throw new Error("Expected message content, transcript, and two table scrollers");
          }

          const compact = scrollers[0];
          const wide = scrollers[1];
          const tolerance = 1;
          return {
            compactUsesContentWidth: compact.clientWidth < content.clientWidth - 80,
            compactNeedsNoHorizontalScroll: compact.scrollWidth <= compact.clientWidth + tolerance,
            wideStaysWithinContent:
              wide.getBoundingClientRect().right <=
              content.getBoundingClientRect().right + tolerance,
            wideHasLocalHorizontalScroll: wide.scrollWidth > wide.clientWidth + tolerance,
            transcriptHasNoHorizontalOverflow:
              transcript.scrollWidth <= transcript.clientWidth + tolerance,
          };
        }),
      )
      .toEqual({
        compactUsesContentWidth: true,
        compactNeedsNoHorizontalScroll: true,
        wideStaysWithinContent: true,
        wideHasLocalHorizontalScroll: true,
        transcriptHasNoHorizontalOverflow: true,
      });
  } finally {
    await secondRun.close();
  }
});

const codeSnippet = ["const copied = true;", "console.log(copied);"].join("\n");
const copyResponse = ["## Copyable snippet", "", "```ts", ...codeSnippet.split("\n"), "```"].join(
  "\n",
);

test("copies a fenced code block from its copy button", async () => {
  test.setTimeout(60_000);
  const userDataDir = await makeUserDataDir();
  const workspacePath = await makeWorkspace("message-markdown-copy-workspace");
  const firstRun = await launchDesktop(userDataDir, {
    initialWorkspaces: [workspacePath],
    testMode: "background",
  });

  let workspaceId = "";
  let sessionId = "";
  try {
    const window = await firstRun.firstWindow();
    await waitForWorkspaceByPath(window, workspacePath);
    await createNamedThread(window, "Markdown copy proof thread");
    const state = await getDesktopState(window);
    workspaceId = state.selectedWorkspaceId;
    sessionId = state.selectedSessionId;
  } finally {
    await firstRun.close();
  }

  const sessionFilePath = await sessionFilePathFromCatalog(userDataDir, { workspaceId, sessionId });
  await appendMessagesToSessionFile(sessionFilePath, [
    { role: "user", text: "Return a copyable snippet." },
    { role: "assistant", text: copyResponse },
  ]);

  const secondRun = await launchDesktop(userDataDir, { testMode: "background" });
  try {
    const window = await secondRun.firstWindow();
    await waitForWorkspaceByPath(window, workspacePath);

    const messageRow = window.locator(".timeline-item--assistant", { hasText: "Copyable snippet" });
    await expect(messageRow).toBeVisible();

    // One fenced block means exactly one copy button, and copy never includes
    // the line numbers.
    const copyButtons = messageRow.getByTestId("code-block-copy");
    await expect(copyButtons).toHaveCount(1);
    await window.mouse.move(4, 4);
    await expect(copyButtons).toHaveCSS("opacity", "0");

    await messageRow.locator(".code-block").hover();
    await expect(copyButtons).toHaveCSS("opacity", "1");

    await copyButtons.click();
    await expect(copyButtons).toContainText("Copied");
    await expect
      // Windows clipboard normalizes line endings to CRLF, so compare after
      // folding them back.
      .poll(() =>
        window.evaluate(() =>
          navigator.clipboard.readText().then((text) => text.replace(/\r\n/g, "\n")),
        ),
      )
      .toBe(codeSnippet);
  } finally {
    await secondRun.close();
  }
});

const wrappedCodeLine = `const second = "${"wrapped-".repeat(40)}tail";`;
const numberedCode = ["const first = 1;", wrappedCodeLine, "const third = 3;"];
const numberedResponse = ["## Numbered snippet", "", "```ts", ...numberedCode, "```"].join("\n");

/** Comparing selections across soft wraps: whitespace runs are not meaningful. */
const normalizeSelectedText = (text: string): string => text.replace(/\s+/g, " ").trim();

test("numbers code lines and selects whole lines from the gutter", async () => {
  test.setTimeout(60_000);
  const userDataDir = await makeUserDataDir();
  const workspacePath = await makeWorkspace("message-markdown-line-numbers-workspace");
  const firstRun = await launchDesktop(userDataDir, {
    initialWorkspaces: [workspacePath],
    testMode: "background",
  });

  let workspaceId = "";
  let sessionId = "";
  try {
    const window = await firstRun.firstWindow();
    await waitForWorkspaceByPath(window, workspacePath);
    await createNamedThread(window, "Markdown line numbers proof thread");
    const state = await getDesktopState(window);
    workspaceId = state.selectedWorkspaceId;
    sessionId = state.selectedSessionId;
  } finally {
    await firstRun.close();
  }

  const sessionFilePath = await sessionFilePathFromCatalog(userDataDir, { workspaceId, sessionId });
  await appendMessagesToSessionFile(sessionFilePath, [
    { role: "user", text: "Return a numbered snippet." },
    { role: "assistant", text: numberedResponse },
  ]);

  const secondRun = await launchDesktop(userDataDir, { testMode: "background" });
  try {
    const window = await secondRun.firstWindow();
    await waitForWorkspaceByPath(window, workspacePath);

    const messageRow = window.locator(".timeline-item--assistant", { hasText: "Numbered snippet" });
    await expect(messageRow).toBeVisible();

    const numbers = messageRow.locator(".code-line__number");
    await expect(numbers).toHaveCount(3);
    // The digits are CSS-generated, so they are asserted on the attribute and the
    // row text must come back without them.
    expect(
      await numbers.evaluateAll((elements) =>
        elements.map((element) => element.getAttribute("data-line-number")),
      ),
    ).toEqual(["1", "2", "3"]);
    expect(
      await messageRow
        .locator(".code-line")
        .evaluateAll((rows) => rows.map((row) => (row.textContent ?? "").trim())),
    ).toEqual(["const first = 1;", wrappedCodeLine, "const third = 3;"]);

    // Wrapping must not add numbers: a wrapped line keeps one number on its first
    // visual row while the row itself grows past a single line box.
    const wrapMetrics = await messageRow.evaluate((element) => {
      const rows = Array.from(element.querySelectorAll<HTMLElement>(".code-line"));
      const gutters = Array.from(element.querySelectorAll<HTMLElement>(".code-line__number"));
      if (rows.length !== 3 || gutters.length !== 3) {
        throw new Error("Expected three numbered code lines");
      }
      const wrappedRow = rows[1];
      const wrappedGutter = gutters[1];
      if (wrappedRow === undefined || wrappedGutter === undefined) {
        throw new Error("Expected a wrapped row and its gutter");
      }
      const heightAt = (index: number) => rows[index]?.getBoundingClientRect().height ?? 0;
      const singleLineHeight = heightAt(0);
      // The digits are generated content, so alignment is asserted on the gutter
      // box: it starts at the row's top and carries exactly one line box.
      const gutterRect = wrappedGutter.getBoundingClientRect();
      const wrappedRect = wrappedRow.getBoundingClientRect();
      return {
        singleLineRowsEqual: Math.abs(heightAt(0) - heightAt(2)) <= 1,
        wrappedRowIsTaller: heightAt(1) >= singleLineHeight * 2 - 1,
        gutterStartsAtRowTop: Math.abs(gutterRect.top - wrappedRect.top) <= 1,
        gutterIsOneLineBoxTall:
          Number.parseFloat(getComputedStyle(wrappedGutter).lineHeight) <= singleLineHeight + 1,
      };
    });
    expect(wrapMetrics).toEqual({
      singleLineRowsEqual: true,
      wrappedRowIsTaller: true,
      gutterStartsAtRowTop: true,
      gutterIsOneLineBoxTall: true,
    });

    const readSelection = async (): Promise<string> =>
      // `document.getSelection()` rather than `window.getSelection()`: inside the
      // page, `window` would shadow the Playwright Page binding from this scope.
      normalizeSelectedText(await window.evaluate(() => document.getSelection()?.toString() ?? ""));

    // A click on the number selects that whole line, numbers excluded.
    await numbers.nth(1).click();
    await expect(messageRow.locator(".code-line--selected")).toHaveCount(1);
    expect(await readSelection()).toBe(normalizeSelectedText(wrappedCodeLine));

    // Dragging from the gutter selects line by line.
    const firstBox = await numbers.nth(0).boundingBox();
    const thirdBox = await numbers.nth(2).boundingBox();
    if (firstBox === null || thirdBox === null) {
      throw new Error("Expected gutter bounding boxes for the first and last line");
    }
    await window.mouse.move(firstBox.x + firstBox.width / 2, firstBox.y + firstBox.height / 2);
    await window.mouse.down();
    await window.mouse.move(thirdBox.x + thirdBox.width / 2, thirdBox.y + thirdBox.height / 2, {
      steps: 8,
    });
    await window.mouse.up();

    await expect(messageRow.locator(".code-line--selected")).toHaveCount(3);
    expect(await readSelection()).toBe(normalizeSelectedText(numberedCode.join(" ")));
  } finally {
    await secondRun.close();
  }
});
