import { expect, test } from "@playwright/test";
import { writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import {
  listNativeComputerWindows,
  nativeComputerHandle,
  nativeComputerRequest,
  parseNativeComputerWindow,
} from "../../electron/computer-use/computer-use-windows";
import { launchNativeWindowFixture } from "../helpers/native-window-fixture";

const helper = resolve(__dirname, "../../build/native/pi-computer-use-windows.exe");

test("cropped capture bounds the screenshot, keeps full-frame geometry and maps element coordinates", async () => {
  test.skip(process.platform !== "win32", "Native Windows helper.");
  test.setTimeout(90_000);
  const fixture = await launchNativeWindowFixture();
  try {
    const target = (await listNativeComputerWindows(helper, "Pi any-window fixture")).find(
      (window) => window.app === "PiAnyWindowFixture",
    );
    expect(target).toBeTruthy();
    const base = {
      handle: nativeComputerHandle(target!),
      identity: target!.identity,
    };
    const full = parseNativeComputerWindow(
      await nativeComputerRequest(helper, { ...base, action: "inspect", includeImage: true }),
    );
    expect(full.width).toBeGreaterThan(200);
    expect(full.height).toBeGreaterThan(150);
    const crop = {
      x: Math.round(full.width / 4),
      y: Math.round(full.height / 4),
      width: Math.round(full.width / 2),
      height: Math.round(full.height / 2),
    };
    const cropped = parseNativeComputerWindow(
      await nativeComputerRequest(helper, {
        ...base,
        action: "inspect",
        includeImage: true,
        crop,
        maxEdge: 200,
      }),
    );
    expect(cropped.image).toBeTruthy();
    expect(cropped.width).toBeLessThanOrEqual(200);
    expect(cropped.height).toBeLessThanOrEqual(200);
    expect(cropped.width).toBeLessThan(full.width);
    expect(cropped.fullWidth).toBe(full.width);
    expect(cropped.fullHeight).toBe(full.height);
    expect(cropped.crop).toEqual(crop);
    expect(cropped.geometry).toBe(full.geometry);
    expect(cropped.image!.length).toBeLessThan(full.image!.length);
    expect(cropped.elements).toBeDefined();
    expect((cropped.elements ?? []).length).toBeLessThanOrEqual((full.elements ?? []).length);
    expect(cropped.visual).toHaveLength(768);
    // Cost measurement on a real window: bounded image, cropped image and text-only.
    const costs: Record<string, unknown>[] = [];
    for (const variant of ["full", "no-image", "crop", "crop-small"] as const) {
      const started = performance.now();
      const result = (await nativeComputerRequest(helper, {
        ...base,
        action: "inspect",
        includeImage: variant === "full" || variant === "crop" || variant === "crop-small",
        ...(variant === "crop" || variant === "crop-small"
          ? { crop, maxEdge: variant === "crop" ? 320 : 160 }
          : {}),
      })) as { image?: string; width: number; height: number; timing?: unknown };
      costs.push({
        variant,
        wallMs: Math.round((performance.now() - started) * 10) / 10,
        responseBytes: JSON.stringify(result).length,
        imageBytes: result.image?.length ?? 0,
        width: result.width,
        height: result.height,
        timing: result.timing,
      });
    }
    const baseline = costs[0]!;
    const compact = costs[1]!;
    const croppedSmall = costs.find((entry) => entry.variant === "crop-small")!;
    expect(compact.responseBytes as number).toBeLessThan((baseline.responseBytes as number) / 2);
    expect(compact.imageBytes).toBe(0);
    expect(croppedSmall.imageBytes as number).toBeLessThan(baseline.imageBytes as number);
    await writeFile(
      test.info().outputPath("observation-costs.json"),
      JSON.stringify(costs, null, 2),
    );
    console.log("Observation costs", JSON.stringify(costs));
    await expect(
      nativeComputerRequest(helper, {
        ...base,
        action: "inspect",
        includeImage: true,
        crop: { x: -1, y: 0, width: 50, height: 50 },
      }),
    ).rejects.toThrow(/crop|bounds|window/i);
  } finally {
    fixture.close();
  }
});
