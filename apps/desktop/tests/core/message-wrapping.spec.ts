import { expect, test, type Locator, type Page } from "@playwright/test";
import {
  createNamedThread,
  launchDesktop,
  makeUserDataDir,
  makeWorkspace,
  setElectronWindowSize,
  waitForWorkspaceByPath,
} from "../helpers/electron-app";

const longUrl = `https://example.com/${"long-url-segment".repeat(24)}`;
const longInlineToken = `INLINE_${"token".repeat(48)}`;
const longFencedLine = `FENCED_${"line".repeat(72)}`;
const wrappingMessage = [
  `Paragraph marker ${longUrl} with inline code \`${longInlineToken}\` at the end.`,
  "",
  "```ts",
  longFencedLine,
  "```",
].join("\n");

const WIDE_STORAGE_KEY = "pi-gui:transcript-wide:v1";
const WINDOW_WIDTH = 1500;
const WINDOW_HEIGHT = 950;
const READING_MEASURE_PX = 768;
const READING_COLUMN_PX = 920;
// `.timeline-pane` reserves a stable scrollbar gutter, so the transcript column is
// narrower than its pane by roughly one scrollbar.
const SCROLLBAR_GUTTER_PX = 10;

interface WrappingMetrics {
  readonly contentWithinRow: boolean;
  readonly paragraphWithinContent: boolean;
  readonly inlineCodeWithinContent: boolean;
  readonly preWithinContent: boolean;
  readonly preHasNoHorizontalOverflow: boolean;
  readonly transcriptHasNoHorizontalOverflow: boolean;
  readonly paragraphText: string;
  readonly inlineCodeText: string;
  readonly fencedCodeText: string;
}

async function getWrappingMetrics(row: Locator): Promise<WrappingMetrics> {
  return row.evaluate((element) => {
    const rowElement = element as HTMLElement;
    const transcript = document.querySelector<HTMLElement>('[data-testid="transcript"]');
    const content = rowElement.querySelector<HTMLElement>(".message__content");
    const paragraph = content?.querySelector<HTMLElement>("p");
    const inlineCode = content?.querySelector<HTMLElement>(":not(pre) > code");
    const pre = content?.querySelector<HTMLElement>("pre");
    const fencedCode = pre?.querySelector<HTMLElement>("code");
    if (!transcript || !content || !paragraph || !inlineCode || !pre || !fencedCode) {
      throw new Error(
        "Expected markdown paragraph, inline code, and fenced code to render in the message row",
      );
    }

    const tolerance = 1;
    const rowRect = rowElement.getBoundingClientRect();
    const contentRect = content.getBoundingClientRect();
    const paragraphRect = paragraph.getBoundingClientRect();
    const inlineCodeRect = inlineCode.getBoundingClientRect();
    const preRect = pre.getBoundingClientRect();
    const within = (child: DOMRect, parent: DOMRect) =>
      child.left >= parent.left - tolerance && child.right <= parent.right + tolerance;

    return {
      contentWithinRow: within(contentRect, rowRect),
      paragraphWithinContent: within(paragraphRect, contentRect),
      inlineCodeWithinContent: within(inlineCodeRect, contentRect),
      preWithinContent: within(preRect, contentRect),
      preHasNoHorizontalOverflow: pre.scrollWidth <= pre.clientWidth + tolerance,
      transcriptHasNoHorizontalOverflow:
        transcript.scrollWidth <= transcript.clientWidth + tolerance,
      paragraphText: paragraph.innerText,
      inlineCodeText: inlineCode.innerText,
      fencedCodeText: fencedCode.innerText,
    };
  });
}

interface TranscriptWidthMetrics {
  readonly maxWidth: string;
  readonly width: number;
  readonly paneWidth: number;
  readonly threadWidth: number;
  readonly composerWidth: number;
  readonly threadLeft: number;
  readonly composerLeft: number;
  readonly transcriptLeft: number;
  readonly storedFlag: string | null;
}

async function readTranscriptWidth(window: Page): Promise<TranscriptWidthMetrics> {
  return window.evaluate((storageKey) => {
    const transcript = document.querySelector<HTMLElement>('[data-testid="transcript"]');
    const pane = document.querySelector<HTMLElement>(".timeline-pane");
    const thread = document.querySelector<HTMLElement>(".conversation--thread");
    const composer = document.querySelector<HTMLElement>(
      ".composer:not(.new-thread__composer) .conversation--composer",
    );
    if (!transcript || !pane || !thread || !composer) {
      throw new Error("Expected the thread transcript, its pane, wrapper, and composer");
    }
    const widthOf = (element: HTMLElement) => Math.round(element.getBoundingClientRect().width);
    const leftOf = (element: HTMLElement) => Math.round(element.getBoundingClientRect().left);
    return {
      maxWidth: getComputedStyle(transcript).maxWidth,
      width: widthOf(transcript),
      paneWidth: widthOf(pane),
      threadWidth: widthOf(thread),
      composerWidth: widthOf(composer),
      threadLeft: leftOf(thread),
      composerLeft: leftOf(composer),
      transcriptLeft: leftOf(transcript),
      storedFlag: localStorage.getItem(storageKey),
    };
  }, WIDE_STORAGE_KEY);
}

test("wraps long markdown content inside transcript message bubbles", async () => {
  test.setTimeout(60_000);
  const userDataDir = await makeUserDataDir();
  const workspacePath = await makeWorkspace("message-wrapping-workspace");
  const harness = await launchDesktop(userDataDir, {
    initialWorkspaces: [workspacePath],
    testMode: "background",
  });

  try {
    const window = await harness.firstWindow();
    await waitForWorkspaceByPath(window, workspacePath);
    await window.getByRole("complementary").getByRole("button", { name: "New thread" }).click();

    const prompt = window.getByLabel("New thread prompt");
    await expect(prompt).toBeVisible();
    await prompt.fill(wrappingMessage);
    await window.getByRole("button", { name: "Start thread" }).click();

    const messageRow = window.locator(".timeline-item--user", { hasText: "Paragraph marker" });
    await expect(messageRow).toBeVisible({ timeout: 15_000 });
    await expect(messageRow.locator(".message__content pre")).toBeVisible();

    await expect
      .poll(() => getWrappingMetrics(messageRow))
      .toMatchObject({
        contentWithinRow: true,
        paragraphWithinContent: true,
        inlineCodeWithinContent: true,
        preWithinContent: true,
        preHasNoHorizontalOverflow: true,
        transcriptHasNoHorizontalOverflow: true,
        paragraphText: expect.stringContaining(longUrl),
        inlineCodeText: longInlineToken,
        fencedCodeText: expect.stringContaining(longFencedLine),
      });
  } finally {
    await harness.close();
  }
});

test("stretches the transcript to the full width and remembers the choice", async () => {
  test.setTimeout(120_000);
  const userDataDir = await makeUserDataDir();
  const workspacePath = await makeWorkspace("transcript-width-workspace");

  let harness = await launchDesktop(userDataDir, {
    initialWorkspaces: [workspacePath],
    testMode: "background",
  });

  try {
    const window = await harness.firstWindow();
    await setElectronWindowSize(harness, window, WINDOW_WIDTH, WINDOW_HEIGHT);
    await createNamedThread(window, "Full width probe");

    const toggle = window.getByTestId("transcript-width-toggle");
    await expect(toggle).toHaveAttribute("aria-label", "Stretch transcript to the full width");
    await expect(window.getByTestId("transcript")).toBeVisible({ timeout: 15_000 });

    const initial = await readTranscriptWidth(window);
    expect(initial.maxWidth).toBe(`${READING_MEASURE_PX}px`);
    expect(initial.width).toBeLessThanOrEqual(READING_MEASURE_PX + 1);
    expect(initial.threadWidth).toBeLessThanOrEqual(READING_COLUMN_PX + 1);
    expect(initial.storedFlag).toBeNull();

    await toggle.click();

    // The column animates, so wait for the widened layout to settle: only then does
    // the transcript share its left edge with the thread wrapper and the composer.
    await expect
      .poll(async () => {
        const metrics = await readTranscriptWidth(window);
        return (
          metrics.width > initial.width + 100 &&
          Math.abs(metrics.transcriptLeft - metrics.threadLeft) <= 1 &&
          Math.abs(metrics.transcriptLeft - metrics.composerLeft) <= 1
        );
      })
      .toBe(true);

    // The reading measure and the outer column cap are both lifted.
    const widened = await readTranscriptWidth(window);
    expect(widened.maxWidth).not.toBe(`${READING_MEASURE_PX}px`);
    expect(widened.threadWidth).toBeGreaterThan(initial.threadWidth + 100);
    expect(widened.composerWidth).toBeGreaterThan(initial.composerWidth + 100);
    expect(widened.paneWidth - widened.width).toBeLessThanOrEqual(SCROLLBAR_GUTTER_PX + 2);
    expect(widened.storedFlag).toBe("true");
  } finally {
    await harness.close();
  }

  // The choice survives a restart, and the button still toggles back.
  harness = await launchDesktop(userDataDir, { testMode: "background" });
  try {
    const window = await harness.firstWindow();
    await setElectronWindowSize(harness, window, WINDOW_WIDTH, WINDOW_HEIGHT);
    await expect(window.locator(".shell.shell--transcript-wide")).toHaveCount(1);
    const toggle = window.getByTestId("transcript-width-toggle");
    await expect(toggle).toHaveAttribute("aria-label", "Fit transcript to the reading width");
    await expect(window.getByTestId("transcript")).toBeVisible({ timeout: 15_000 });
    await expect
      .poll(async () => {
        const metrics = await readTranscriptWidth(window);
        return metrics.width > metrics.paneWidth - SCROLLBAR_GUTTER_PX - 2;
      })
      .toBe(true);

    await toggle.click();
    await expect
      .poll(async () => (await readTranscriptWidth(window)).maxWidth)
      .toBe(`${READING_MEASURE_PX}px`);
    expect((await readTranscriptWidth(window)).storedFlag).toBe("false");
  } finally {
    await harness.close();
  }
});
