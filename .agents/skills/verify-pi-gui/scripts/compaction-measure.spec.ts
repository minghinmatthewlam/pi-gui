import { expect, test } from "@playwright/test";
import { chmod, mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  getDesktopState,
  launchDesktop,
  type DesktopHarness,
} from "../../../../apps/desktop/tests/helpers/electron-app";
import { sessionFilePathFromCatalog } from "../../../../apps/desktop/tests/helpers/session-file";
import { realProviderFixture } from "./provider-fixture";

const RESERVE = 120_000;
const KEEP_RECENT = 8_000;
const MAX_TURNS = 12;
const MARKERS = ["ZEBRA-42", "ORBIT-17", "COPPER-9"] as const;

/**
 * Bounded upstream-compaction measurement: a small context window forces one compaction,
 * then marker questions show whether the summary preserved early facts. Metrics are
 * evidence, not a performance gate; a run without a compaction is inconclusive.
 */
test("measures upstream compaction cost and summary retention", async () => {
  test.setTimeout(900_000);
  const evidence = process.env.PI_GUI_PROOF_DIR!;
  const source = process.env.PI_APP_REAL_AUTH_SOURCE_DIR;
  const provider = process.env.PI_GUI_PROVIDER;
  const model = process.env.PI_GUI_MODEL;
  if (process.env.PI_APP_REAL_AUTH !== "1" || !source || !provider || !model) {
    throw new Error(
      "BLOCKED: compaction measurement requires explicit real-auth source, provider and model",
    );
  }

  const providerFixture = await realProviderFixture(source, provider);
  const providerEntry = providerFixture.models?.providers?.[provider] as
    Record<string, unknown> | undefined;
  if (!providerEntry) {
    throw new Error(
      "BLOCKED: compaction measurement needs a models.json provider entry for the selected provider",
    );
  }

  const privateRoot = await mkdtemp(join(tmpdir(), "pi-gui-compaction-private-"));
  await chmod(privateRoot, 0o700);
  const profile = join(privateRoot, "profile");
  const agentDir = join(privateRoot, "agent");
  await mkdir(agentDir, { mode: 0o700 });
  await writeFile(join(agentDir, "auth.json"), JSON.stringify(providerFixture.credentials), {
    mode: 0o600,
  });
  await writeFile(join(agentDir, "models.json"), JSON.stringify(providerFixture.models), {
    mode: 0o600,
  });
  await writeFile(
    join(agentDir, "settings.json"),
    JSON.stringify({
      defaultProvider: provider,
      defaultModel: model,
      defaultThinkingLevel: "off",
      enabledModels: [`${provider}/${model}`],
      compaction: { enabled: true, reserveTokens: RESERVE, keepRecentTokens: KEEP_RECENT },
    }),
  );

  const workspace = join(evidence, "workspace");
  await mkdir(workspace, { recursive: true });

  let harness: DesktopHarness | undefined;
  let page = undefined as Awaited<ReturnType<DesktopHarness["firstWindow"]>> | undefined;
  const row = () => page!.locator(".session-row--active");
  const assistant = () => page!.locator(".timeline-item--assistant .message__content");

  const waitIdle = async () => {
    await expect(row()).toHaveAttribute("data-sidebar-indicator", "running", {
      timeout: 30_000,
    });
    await expect(row()).not.toHaveAttribute("data-sidebar-indicator", "running", {
      timeout: 300_000,
    });
    await expect(page!.getByTestId("composer-error-banner")).toHaveCount(0);
  };

  try {
    harness = await launchDesktop(profile, {
      agentDir,
      initialWorkspaces: [workspace],
      scrubProviderEnv: true,
      envOverrides: { PI_APP_TEST_MODE: undefined },
    });
    await harness.focusWindow();
    page = await harness.firstWindow();

    await page
      .getByRole("complementary")
      .getByRole("button", { name: "New thread", exact: true })
      .click();
    await page.getByLabel("New thread prompt", { exact: true }).fill(turnPrompt(1));
    await page.getByRole("button", { name: "Start thread", exact: true }).click();
    await waitIdle();
    const sessionId = await row().getAttribute("data-session-id");
    if (!sessionId) throw new Error("No active session");
    const desktopState = await getDesktopState(page);
    const sessionRef = { workspaceId: desktopState.selectedWorkspaceId!, sessionId };
    const sessionFile = await sessionFilePathFromCatalog(profile, sessionRef);

    const turns: unknown[] = [];
    for (let turn = 1; turn <= MAX_TURNS; turn += 1) {
      if (turn > 1) {
        await page.getByTestId("composer").fill(turnPrompt(turn));
        await page.getByTestId("send").click();
        await waitIdle();
      }
      const parsed = await readSessionMetrics(sessionFile);
      turns.push({
        turn,
        assistantMessages: parsed.assistantMessages.length,
        latestUsage: parsed.assistantMessages.at(-1)?.usage,
        compactions: parsed.compactions,
        fileBytes: parsed.fileBytes,
      });
      await writeFile(join(evidence, "compaction-metrics.json"), JSON.stringify(turns, null, 2));
      if (parsed.compactions.length > 0) break;
    }

    const parsed = await readSessionMetrics(sessionFile);
    const compactions = parsed.compactions;
    if (compactions.length === 0) {
      throw new Error(
        `INCONCLUSIVE: no compaction after ${turns.length} turns (reserve ${RESERVE}, keepRecent ${KEEP_RECENT})`,
      );
    }

    const quality: Array<{ marker: string; answer: string; retained: boolean }> = [];
    for (const [index, marker] of MARKERS.entries()) {
      await page
        .getByTestId("composer")
        .fill(
          `What code did I ask you to remember in turn ${index + 1}? Reply with only that code.`,
        );
      await page.getByTestId("send").click();
      await waitIdle();
      const answer = (await assistant().last().textContent())?.trim() ?? "";
      quality.push({ marker, answer, retained: answer.includes(marker) });
    }
    await writeFile(join(evidence, "compaction-quality.json"), JSON.stringify(quality, null, 2));
    await page.screenshot({ path: join(evidence, "compaction.png") });
    expect(quality.filter((item) => item.retained).length).toBeGreaterThanOrEqual(2);
    await writeFile(
      join(evidence, "result.json"),
      JSON.stringify(
        {
          result: "passed",
          provider,
          model,
          reserve: RESERVE,
          keepRecent: KEEP_RECENT,
          turns: turns.length,
          compactions: compactions.length,
        },
        null,
        2,
      ),
    );
  } finally {
    if (harness) await harness.close().catch(() => undefined);
    await writeFile(
      join(evidence, "cleanup.json"),
      JSON.stringify({ closed: harness === undefined }, null, 2),
    );
  }
});

function turnPrompt(turn: number): string {
  const marker = MARKERS[turn - 1];
  return `${
    marker ? `Remember the code ${marker}. ` : ""
  }Do not use tools. Write 80 numbered lines about topic ${turn} in software engineering, at least 10 words per line. Begin with TURN${turn}_BEGIN and finish with TURN${turn}_DONE.`;
}

async function readSessionMetrics(sessionFile: string): Promise<{
  readonly assistantMessages: ReadonlyArray<{ usage?: unknown }>;
  readonly compactions: ReadonlyArray<Record<string, unknown>>;
  readonly fileBytes: number;
}> {
  const text = await readFile(sessionFile, "utf8");
  const assistantMessages: Array<{ usage?: unknown }> = [];
  const compactions: Array<Record<string, unknown>> = [];
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    const entry = JSON.parse(line) as Record<string, unknown>;
    const message = entry.message as Record<string, unknown> | undefined;
    if (entry.type === "message" && message?.role === "assistant") {
      assistantMessages.push({ usage: message.usage });
    }
    if (entry.type === "compaction") {
      compactions.push({
        tokensBefore: entry.tokensBefore,
        usage: entry.usage,
        summaryChars: typeof entry.summary === "string" ? entry.summary.length : undefined,
      });
    }
  }
  return { assistantMessages, compactions, fileBytes: Buffer.byteLength(text) };
}
