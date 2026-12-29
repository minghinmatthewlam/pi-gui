import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import {
  createNamedThread,
  getRealAuthConfig,
  launchDesktop,
  makeUserDataDir,
  makeWorkspace,
  stubNextOpenDialog,
} from "../helpers/electron-app";

test("OpenCode Go Flash reads an image attached through the composer", async () => {
  const auth = getRealAuthConfig();
  test.skip(!auth.enabled, auth.skipReason);
  const { default: sharp } = await import("sharp");
  const workspace = await makeWorkspace("flash-image-live");
  const imagePath = join(workspace, "probe.png");
  const png = await sharp(
    Buffer.from(
      '<svg width="520" height="160" xmlns="http://www.w3.org/2000/svg"><rect width="520" height="160" fill="white"/><rect x="20" y="20" width="80" height="80" fill="red"/><text x="120" y="80" font-size="44" fill="black">R7K-294</text></svg>',
    ),
  )
    .png()
    .toBuffer();
  await writeFile(imagePath, png);
  await writeFile(
    join(workspace, "tool-probe.png"),
    await sharp(
      Buffer.from(
        '<svg width="520" height="160" xmlns="http://www.w3.org/2000/svg"><rect width="520" height="160" fill="white"/><rect x="20" y="20" width="80" height="80" fill="blue"/><text x="120" y="80" font-size="44" fill="black">G6T-813</text></svg>',
      ),
    )
      .png()
      .toBuffer(),
  );
  const harness = await launchDesktop(await makeUserDataDir(), {
    initialWorkspaces: [workspace],
    realAuthSourceDir: auth.sourceDir,
    enabledModels: ["opencode-go/deepseek-v4.1-flash"],
    testMode: "foreground",
    envOverrides: { PI_GUI_LOCAL_ONLY: "0" },
  });
  try {
    const page = await harness.firstWindow();
    await createNamedThread(page, "Flash native vision proof");
    await stubNextOpenDialog(harness, [imagePath]);
    await page.getByRole("button", { name: "Attach files" }).click();
    await expect(page.locator(".composer-attachment")).toHaveCount(1);
    await page
      .getByTestId("composer")
      .fill(
        "Read the code printed in the attached image and name the square color in English. Answer in one short line. Use the image directly; do not use tools.",
      );
    await page.getByTestId("composer").press("Enter");
    const answer = page.locator(".timeline-item--assistant").last();
    await expect(answer).toContainText("R7K-294", { timeout: 45_000 });
    await expect(answer).toContainText(/red/i);
    await page.screenshot({ path: test.info().outputPath("flash-image.png") });
    await page
      .getByTestId("composer")
      .fill(
        "Use the read tool to open tool-probe.png in this workspace. Read its printed code and name the square color in English. Answer in one short line.",
      );
    await page.getByTestId("composer").press("Enter");
    await expect(page.locator(".timeline-item--assistant").last()).toContainText("G6T-813", {
      timeout: 45_000,
    });
    await expect(page.locator(".timeline-item--assistant").last()).toContainText(/blue/i);
    await expect(page.locator(".timeline-tool").first()).toBeVisible();
    await page.screenshot({ path: test.info().outputPath("flash-tool-image.png") });
  } finally {
    await harness.close();
  }
});
