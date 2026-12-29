import { expect, test } from "@playwright/test";
import { parseProcessMemorySample } from "../../electron/platform/desktop-memory";

test("tracks LM Studio and Strata independently and keeps unavailable readings unknown", () => {
  expect(parseProcessMemorySample("123|456")).toEqual({ llama: 123, strata: 456 });
  expect(parseProcessMemorySample("0|0")).toEqual({ llama: 0, strata: 0 });
  expect(parseProcessMemorySample("-|456")).toEqual({ llama: undefined, strata: 456 });
  expect(parseProcessMemorySample("123|-")).toEqual({ llama: 123, strata: undefined });
  expect(parseProcessMemorySample("oops")).toEqual({ llama: undefined, strata: undefined });
  expect(parseProcessMemorySample("-1|Infinity")).toEqual({ llama: undefined, strata: undefined });
});
