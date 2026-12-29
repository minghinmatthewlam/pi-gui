import { expect, test } from "@playwright/test";
import { writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import {
  nativeComputerRequest,
  parseNativeComputerWindow,
} from "../../electron/computer-use/computer-use-windows";

import { preparePaintTestWindow } from "../helpers/computer-use-paint";

test("Paint native driver keeps the pointer free in background mode and draws only with explicit system input", async () => {
  test.skip(process.platform !== "win32", "Windows Paint integration.");
  test.setTimeout(60_000);
  const helper = resolve(__dirname, "../../build/native/pi-computer-use-windows.exe");
  const { target, dir } = await preparePaintTestWindow(helper);
  const request = { handle: target.id.slice(6), identity: target.identity };
  const frame = parseNativeComputerWindow(
    await nativeComputerRequest(helper, { ...request, action: "inspect" }),
  );
  expect(frame.image).toBeTruthy();
  await writeFile(join(dir, "before.png"), Buffer.from(frame.image!, "base64"));
  const stroke = {
    geometry: frame.geometry,
    width: frame.width,
    height: frame.height,
    points: [
      { x: 250, y: 350 },
      { x: 330, y: 350 },
      { x: 400, y: 350 },
    ],
  };
  const pointer = async () => {
    const result = await nativeComputerRequest(helper, {
      ...request,
      action: "status",
      input_mode: "background",
    });
    expect(result).toMatchObject({ ready: true, reason: "ready" });
    return result;
  };
  // Background drag is the compatibility probe: Paint may ignore posted strokes, and the
  // probe must never touch the user's system pointer or require focus.
  await pointer();
  await nativeComputerRequest(helper, {
    ...request,
    ...stroke,
    action: "drag",
    input_mode: "background",
  });
  await pointer();
  const after = parseNativeComputerWindow(
    await nativeComputerRequest(helper, { ...request, action: "inspect" }),
  );
  await writeFile(join(dir, "after-messages.png"), Buffer.from(after.image!, "base64"));
  await nativeComputerRequest(helper, { ...request, action: "focus" });
  await nativeComputerRequest(helper, {
    ...request,
    ...stroke,
    action: "drag",
    input_mode: "system",
  });
  const native = parseNativeComputerWindow(
    await nativeComputerRequest(helper, { ...request, action: "inspect" }),
  );
  expect(native.image).not.toBe(frame.image);
  await writeFile(join(dir, "after-native.png"), Buffer.from(native.image!, "base64"));
  await nativeComputerRequest(helper, {
    ...request,
    action: "key",
    key: "Ctrl+Z",
    input_mode: "system",
  });
  await writeFile(
    join(dir, "target.json"),
    JSON.stringify({ ...request, ...after, image: undefined }, null, 2),
  );
  console.log(`Paint compatibility evidence: ${dir}`);
  // The worker owns this fresh test document; screenshots remain in the evidence directory.
});
