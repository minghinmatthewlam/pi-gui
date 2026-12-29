import { expect, test } from "@playwright/test";
import { scaleBrowserBounds } from "../../electron/browser/browser-bounds";

test("bounds панели пересчитываются из CSS-пикселей в DIP по zoom", () => {
  expect(scaleBrowserBounds({ x: 10, y: 20, width: 300, height: 400 }, 1)).toEqual({
    x: 10,
    y: 20,
    width: 300,
    height: 400,
  });
  expect(scaleBrowserBounds({ x: 10, y: 20, width: 300, height: 400 }, 1.25)).toEqual({
    x: 12.5,
    y: 25,
    width: 375,
    height: 500,
  });
  expect(scaleBrowserBounds({ x: 10, y: 20, width: 300, height: 400 }, 0.8)).toEqual({
    x: 8,
    y: 16,
    width: 240,
    height: 320,
  });
  expect(scaleBrowserBounds({ x: 1, y: 2, width: 3, height: 4 }, Number.NaN)).toEqual({
    x: 1,
    y: 2,
    width: 3,
    height: 4,
  });
  expect(scaleBrowserBounds(null, 1.5)).toBeNull();
});
