import { expect, test } from "@playwright/test";
import {
  createNamedThread,
  emitTestSessionEvent,
  getDesktopState,
  launchDesktop,
  makeUserDataDir,
  makeWorkspace,
  waitForWorkspaceByPath,
} from "../helpers/electron-app";

test("new prose fades during streaming without replaying old words or animating code/history", async () => {
  const workspacePath = await makeWorkspace("streaming-words");
  const harness = await launchDesktop(await makeUserDataDir(), {
    initialWorkspaces: [workspacePath],
    testMode: "foreground",
  });
  try {
    const page = await harness.firstWindow();
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await waitForWorkspaceByPath(page, workspacePath);
    await createNamedThread(page, "Плавный текст");
    const state = await getDesktopState(page);
    const workspaceRecord = state.workspaces.find((w) => w.id === state.selectedWorkspaceId)!;
    const sessionRef = { workspaceId: workspaceRecord.id, sessionId: state.selectedSessionId! };
    const workspace = {
      workspaceId: workspaceRecord.id,
      path: workspacePath,
      displayName: workspaceRecord.name,
    };
    const timestamp = new Date().toISOString();
    const runId = "word-fade-run";
    const snapshot = { ref: sessionRef, workspace, title: "Плавный текст", updatedAt: timestamp };
    await page.evaluate(() => {
      const log: string[] = [];
      (window as unknown as { wordTransitions: string[] }).wordTransitions = log;
      document.addEventListener("transitionrun", (event) => {
        if (
          event instanceof TransitionEvent &&
          event.propertyName === "opacity" &&
          event.target instanceof Element &&
          event.target.matches(".message__stream-word")
        )
          log.push(event.target.textContent ?? "");
      });
    });
    await emitTestSessionEvent(harness, {
      type: "sessionUpdated",
      sessionRef,
      timestamp,
      runId,
      snapshot: { ...snapshot, status: "running", runningRunId: runId },
    });
    const append = (text: string) =>
      emitTestSessionEvent(harness, {
        type: "assistantDelta",
        sessionRef,
        timestamp: new Date().toISOString(),
        runId,
        text,
      });
    await append("Старый текст. ");
    const content = page.locator(".timeline-item--assistant .message__content");
    await expect(content).toContainText("Старый текст.");
    await append("Новые слова **важно**.\n\n```ts\nconst value = 1;\n```\n\n");
    await expect(content).toContainText("Новые слова");
    await expect(content.locator(".message__stream-word").first()).toBeVisible();
    await test.info().attach("word-state.json", {
      contentType: "application/json",
      body: JSON.stringify(
        await content.evaluate((el) => ({
          reduced: matchMedia("(prefers-reduced-motion: reduce)").matches,
          startingStyle: "CSSStartingStyleRule" in window,
          words: [...el.querySelectorAll(".message__stream-word")].map((word) => ({
            text: word.textContent,
            className: word.className,
            transition: getComputedStyle(word).transition,
            opacity: getComputedStyle(word).opacity,
          })),
        })),
        null,
        2,
      ),
    });
    await expect
      .poll(() =>
        page.evaluate(() =>
          (window as unknown as { wordTransitions: string[] }).wordTransitions.some((t) =>
            t.includes("Новые"),
          ),
        ),
      )
      .toBe(true);
    await expect(content.locator("strong")).toHaveText("важно");
    await expect(content.locator("code")).toHaveText("const value = 1;");
    await expect(content.locator("code .message__stream-word")).toHaveCount(0);
    await append("Formula: $x^");
    await expect(content).toContainText("Formula:");
    await append("2$.\n\n");
    await expect(content.locator(".katex")).toHaveCount(1);
    await expect(content.locator(".katex math")).toHaveCount(1);
    await expect(content.locator(".katex .message__stream-word")).toHaveCount(0);
    await content
      .locator(".message__stream-word")
      .first()
      .evaluate((el) => {
        (window as unknown as { firstStreamWord: Element }).firstStreamWord = el;
      });
    await append("Ещё текст.");
    await expect(content).toContainText("Ещё текст.");
    expect(
      await content
        .locator(".message__stream-word")
        .first()
        .evaluate(
          (el) => (window as unknown as { firstStreamWord: Element }).firstStreamWord === el,
        ),
    ).toBe(true);
    const transitions = await page.evaluate(
      () => (window as unknown as { wordTransitions: string[] }).wordTransitions,
    );
    expect(transitions.some((t) => t.includes("Старый"))).toBe(false);
    expect(transitions.filter((t) => t.includes("Новые"))).toHaveLength(1);
    await page.emulateMedia({ reducedMotion: "reduce" });
    await append(" Без анимации.");
    await expect(content).toContainText("Без анимации.");
    const reducedDuration = await content
      .locator(".message__stream-word")
      .last()
      .evaluate((el) => parseFloat(getComputedStyle(el).transitionDuration));
    expect(reducedDuration).toBeLessThanOrEqual(0.001);
    await emitTestSessionEvent(harness, {
      type: "runCompleted",
      sessionRef,
      timestamp,
      runId,
      snapshot: { ...snapshot, status: "idle" },
    });
    await expect(content.locator(".message__stream-word")).toHaveCount(0);
    await expect(content).toContainText("Старый текст. Новые слова важно.");
    await expect(content).toContainText("Ещё текст. Без анимации.");
  } finally {
    await harness.close();
  }
});
