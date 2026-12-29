import { expect, test } from "@playwright/test";
import type { UsageDayEntry } from "../../../contracts/usage-stats";
import {
  aggregateByModelForPeriod,
  isAutomatedModel,
} from "../../src/features/usage-stats/usage-stats-data";

const days: UsageDayEntry[] = [
  {
    date: "2026-12-04",
    tokens: 1_720,
    byModel: { strata: 1_000, "infrastructure-fixture": 720 },
    weightedTokens: 1_000,
    cacheReadTokens: 0,
  },
  {
    date: "2026-12-05",
    tokens: 1_080,
    byModel: { strata: 1_000, probe: 50, unknown: 30 },
    weightedTokens: 1_000,
    cacheReadTokens: 0,
  },
];

test("automated models are recognised by name, not only by exact spelling", () => {
  for (const name of [
    "infrastructure-fixture",
    "Infrastructure-Fixture",
    "probe",
    "PROBE",
    "unknown",
    "",
  ])
    expect(isAutomatedModel(name)).toBe(true);
  for (const name of ["strata", "inkling-2-mini-gsq-rco-iq3_s", "qwen3.8-27b"])
    expect(isAutomatedModel(name)).toBe(false);
});

test("the chart aggregates the user's real work and drops fixture tokens from the total", () => {
  const data = aggregateByModelForPeriod(days, 7);
  expect(data.models).toEqual(["strata"]);
  expect(data.total).toBe(2_000);
  expect(data.series).toEqual([
    { date: "2026-12-04", byModel: [{ model: "strata", tokens: 1_000 }] },
    { date: "2026-12-05", byModel: [{ model: "strata", tokens: 1_000 }] },
  ]);
});

test("a period with only automated tokens produces no series and no total", () => {
  const data = aggregateByModelForPeriod(
    [{ date: "2026-12-05", tokens: 720, byModel: { "infrastructure-fixture": 720 } }],
    7,
  );
  expect(data.models).toEqual([]);
  expect(data.total).toBe(0);
  expect(data.series).toEqual([{ date: "2026-12-05", byModel: [] }]);
});
