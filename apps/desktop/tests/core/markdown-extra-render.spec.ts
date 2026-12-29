import { copyFile, mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { expect, test } from "@playwright/test";
import {
  launchDesktop,
  makeUserDataDir,
  makeWorkspace,
  seedAgentDir,
  seedNamedTextSessionFixture,
  selectSession,
  TINY_PNG_BASE64,
} from "../helpers/electron-app";

const SESSION_TITLE = "Rich extras proof";

const ASSISTANT_RESPONSE = [
  "## Rich extras",
  "",
  '![Демо-видео](assets/hero.webm "Видео-демо")',
  "![Звук](assets/tone.wav)",
  "",
  "```mermaid",
  "flowchart LR",
  "  Client --> Gateway --> Service",
  "```",
  "",
  "```diff",
  "--- a/src/app.ts",
  "+++ b/src/app.ts",
  "@@ -1,2 +1,2 @@",
  "-line one",
  "+line one changed",
  " context",
  "```",
  "",
  "```compare",
  "assets/before.png | До",
  "assets/after.png | После",
  "```",
  "",
  "```chart",
  '{"type":"bar","title":"Tokens","labels":["alpha","beta","gamma"],"values":[100,20,300],"unit":" tok"}',
  "```",
  "",
  "```chart",
  "data/results.csv",
  "```",
  "",
  "```chart",
  '{"type":"line","title":"Multi","labels":["a","b"],"series":[{"name":"s1","values":[1,2]},{"name":"s2","values":[2,3]},{"name":"s3","values":[3,2]},{"name":"s4","values":[4,1]},{"name":"s5","values":[5,2]},{"name":"s6","values":[6,3]}]}',
  "```",
  "",
  "See data/results.csv, data/items.json, data/config.json, data/missing.csv, test/fixtures/missing.json, src/app.ts:1 and [video file](assets/hero.webm).",
].join("\n");

function wavBytes(): Buffer {
  const sampleRate = 8000;
  const samples = 1600;
  const data = Buffer.alloc(samples, 128);
  const header = Buffer.alloc(44);
  header.write("RIFF", 0, "ascii");
  header.writeUInt32LE(36 + data.length, 4);
  header.write("WAVE", 8, "ascii");
  header.write("fmt ", 12, "ascii");
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate, 28);
  header.writeUInt16LE(1, 32);
  header.writeUInt16LE(8, 34);
  header.write("data", 36, "ascii");
  header.writeUInt32LE(data.length, 40);
  return Buffer.concat([header, data]);
}

test("assistant markdown renders mermaid, diff, media, compare, charts and sortable tables", async () => {
  test.setTimeout(180_000);
  const userDataDir = await makeUserDataDir();
  const agentDir = join(userDataDir, "agent");
  const workspacePath = await makeWorkspace("rich-extras-render");
  await mkdir(join(workspacePath, "assets"), { recursive: true });
  await mkdir(join(workspacePath, "data"), { recursive: true });
  await mkdir(join(workspacePath, "src"), { recursive: true });
  const png = Buffer.from(TINY_PNG_BASE64, "base64");
  await writeFile(join(workspacePath, "assets", "before.png"), png);
  await writeFile(join(workspacePath, "assets", "after.png"), png);
  await writeFile(join(workspacePath, "assets", "tone.wav"), wavBytes());
  await copyFile(
    resolve(__dirname, "../../../..", "apps/website/public/media/hero.webm"),
    join(workspacePath, "assets", "hero.webm"),
  );
  await writeFile(
    join(workspacePath, "data", "results.csv"),
    'name,note,tokens\nalpha,first,100\nbeta,second,20\ngamma,third,300\n"delta, team",quoted,50\n',
    "utf8",
  );
  await writeFile(
    join(workspacePath, "data", "items.json"),
    JSON.stringify([
      { name: "one", score: 2 },
      { name: "two", score: 10 },
    ]),
    "utf8",
  );
  await writeFile(
    join(workspacePath, "data", "config.json"),
    JSON.stringify({ nested: { enabled: true }, count: 2 }),
    "utf8",
  );
  await writeFile(
    join(workspacePath, "src", "app.ts"),
    "line one\ncontext\nexport const ready = true;\n",
    "utf8",
  );
  await seedAgentDir(agentDir);
  await seedNamedTextSessionFixture(agentDir, workspacePath, {
    title: SESSION_TITLE,
    userText: "Show every rich block",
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
    const messageRow = window.locator(".timeline-item--assistant", { hasText: "Rich extras" });
    await expect(messageRow).toBeVisible();

    // Mermaid
    const mermaid = messageRow.getByTestId("markdown-mermaid");
    const mermaidSvg = mermaid.getByTestId("markdown-mermaid-svg").locator("svg");
    await expect(mermaidSvg).toBeVisible({
      timeout: 20_000,
    });
    await expect
      .poll(async () => {
        const box = await mermaidSvg.boundingBox();
        return box?.width ?? 0;
      })
      .toBeGreaterThan(140);
    await mermaid.getByTestId("markdown-mermaid-toggle").click();
    await expect(mermaid.getByTestId("markdown-mermaid-source")).toContainText("flowchart LR");
    await mermaid.getByTestId("markdown-mermaid-toggle").click();
    await expect(mermaid.getByTestId("markdown-mermaid-svg")).toBeVisible();

    // Diff
    const diff = messageRow.getByTestId("markdown-diff");
    await expect(diff).toBeVisible();
    await expect(diff.locator(".diff-line--removed")).toContainText("line one");
    await expect(diff.locator(".diff-line--added")).toContainText("line one changed");

    // Video and audio
    const video = messageRow.getByTestId("markdown-video");
    await expect(video).toBeVisible();
    await expect(video).toHaveAttribute("src", /^pi-gui-media:\/\/media\//);
    await expect
      .poll(() => video.evaluate((element: HTMLVideoElement) => element.readyState), {
        timeout: 20_000,
      })
      .toBeGreaterThanOrEqual(1);
    const audio = messageRow.getByTestId("markdown-audio");
    await expect(audio).toBeVisible();
    await expect(audio).toHaveAttribute("src", /^pi-gui-media:\/\/media\//);
    await expect
      .poll(() => audio.evaluate((element: HTMLAudioElement) => element.readyState), {
        timeout: 15_000,
      })
      .toBeGreaterThanOrEqual(1);

    // Compare slider
    const compare = messageRow.getByTestId("markdown-compare");
    await expect(compare.getByTestId("compare-before")).toHaveAttribute(
      "src",
      /^data:image\/png;base64,/,
    );
    const after = compare.getByTestId("compare-after");
    await expect(compare.getByTestId("compare-value")).toHaveText("50%");
    const slider = compare.getByTestId("compare-slider");
    await slider.focus();
    await slider.press("ArrowRight");
    await expect(compare.getByTestId("compare-value")).toHaveText("51%");
    await expect(after).toHaveAttribute("style", /inset\(0px 0px 0px 51%\)|inset\(0 0 0 51%\)/);

    // Charts: inline JSON + CSV-backed + wrapped multi-series legend
    const charts = messageRow.getByTestId("markdown-chart");
    await expect(charts).toHaveCount(3);
    await expect(messageRow.getByTestId("markdown-chart-svg")).toHaveCount(3);
    const inlineChart = charts.nth(0);
    await expect(inlineChart.locator(".message-chart__bar")).toHaveCount(3);
    await expect(inlineChart.locator(".message-chart__title")).toHaveText("Tokens");
    await expect(charts.nth(1).locator(".message-chart__bar")).toHaveCount(4);
    const multiChart = charts.nth(2);
    await expect(multiChart.locator(".message-chart__legend")).toHaveCount(6);
    await expect(multiChart.getByTestId("markdown-chart-svg")).toHaveAttribute(
      "viewBox",
      "0 0 560 274",
    );

    // No REFERENCES block under replies; referenced data files still render as table cards
    await expect(messageRow.getByTestId("message-references")).toHaveCount(0);
    const csvCard = messageRow.locator(
      '[data-testid="workspace-data-table"][data-table-path="data/results.csv"]',
    );
    await expect(csvCard).toBeVisible();
    await expect(csvCard.getByTestId("workspace-table-row")).toHaveCount(4);
    const search = csvCard.getByTestId("workspace-table-search");
    await search.fill("beta");
    await expect(csvCard.getByTestId("workspace-table-status")).toHaveText("1 of 4 rows");
    await expect(csvCard.getByTestId("workspace-table-row")).toHaveCount(1);
    await expect(csvCard.getByTestId("workspace-table-row")).toContainText("beta");
    await search.fill("");
    const tokensHeader = csvCard
      .getByTestId("workspace-table-header")
      .filter({ hasText: "tokens" });
    await tokensHeader.click();
    await expect(csvCard.getByTestId("workspace-table-row").first()).toContainText("beta");
    await tokensHeader.click();
    await expect(csvCard.getByTestId("workspace-table-row").first()).toContainText("gamma");

    const jsonCard = messageRow.locator(
      '[data-testid="workspace-data-table"][data-table-path="data/items.json"]',
    );
    await expect(jsonCard).toBeVisible();
    await expect(jsonCard.getByTestId("workspace-table-row")).toHaveCount(2);
    await expect(jsonCard).toContainText("one");
    // Missing files and non-tabular JSON mentions never render error cards or raw IPC errors.
    await expect(messageRow.getByTestId("workspace-data-table")).toHaveCount(2);
    await expect(messageRow).not.toContainText("Error invoking remote method");
    await expect(messageRow).not.toContainText("ENOENT");

    // Media file link opens the Files panel media player
    await messageRow.getByRole("button", { name: "video file" }).click();
    await expect(window.getByTestId("file-workbench")).toBeVisible();
    await expect(window.getByTestId("file-workbench-preview").locator("video")).toHaveAttribute(
      "src",
      /^pi-gui-media:\/\/media\//,
    );

    // Diff "Open file" opens Files at the target path
    await diff.getByTestId("markdown-diff-open-file").click();
    await expect(window.getByTestId("file-workbench")).toBeVisible();
    await expect(window.getByTestId("file-workbench-preview")).toContainText("line one");
  } finally {
    await harness.close();
  }
});
