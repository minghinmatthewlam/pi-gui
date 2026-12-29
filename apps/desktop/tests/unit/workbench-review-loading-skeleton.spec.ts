import { expect, test } from "@playwright/test";
import { skeletonLineWidths } from "../../src/ui/loading-skeleton";

test("loading skeleton for workbench/review renders varied line widths", () => {
  const widths = skeletonLineWidths(8);
  expect(widths).toHaveLength(8);
  expect(widths.slice(0, 2)).toEqual(["100%", "86%"]);
  expect(widths[6]).toBe("100%");
  expect(widths.every((width) => width.endsWith("%"))).toBe(true);
});
