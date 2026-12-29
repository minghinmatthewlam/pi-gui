import { expect, test } from "@playwright/test";
import { readRangeLabel } from "../../src/features/conversation/tool-file-path";

test("read rows expose the requested line range", () => {
  expect(readRangeLabel({ offset: 50, limit: 50 })).toBe("50–99");
  expect(readRangeLabel({ offset: 1, limit: 50 })).toBe("1–50");
  expect(readRangeLabel({ offset: 700 })).toBe("700+");
  expect(readRangeLabel({ limit: 20 })).toBe("1–20");
  expect(readRangeLabel({ path: "src/file.ts" })).toBeUndefined();
  expect(readRangeLabel(null)).toBeUndefined();
});
