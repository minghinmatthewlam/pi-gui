import { expect, test } from "@playwright/test";
import { writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import {
  listNativeComputerWindows,
  nativeComputerHandle,
  nativeComputerRequest,
  parseNativeComputerWindow,
} from "../../electron/computer-use/computer-use-windows";

test("discovers an existing browser without a supplied browser name and reads its controls", async () => {
  test.skip(process.platform !== "win32", "Windows browser integration.");
  const helper = resolve(__dirname, "../../build/native/pi-computer-use-windows.exe");
  const windows = await listNativeComputerWindows(helper);
  const browser = windows.find((window) => window.kind === "browser");
  expect(browser, "An already open browser must be discoverable").toBeTruthy();
  const frame = parseNativeComputerWindow(
    await nativeComputerRequest(helper, {
      action: "inspect",
      handle: nativeComputerHandle(browser!),
      identity: browser!.identity,
    }),
  );
  expect(frame.image).toBeTruthy();
  expect(frame.elements?.length).toBeGreaterThan(0);
  await writeFile(test.info().outputPath("browser.png"), Buffer.from(frame.image!, "base64"));
  await writeFile(
    test.info().outputPath("browser-elements.json"),
    JSON.stringify(frame.elements, null, 2),
  );
});
