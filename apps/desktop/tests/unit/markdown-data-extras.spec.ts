import { expect, test } from "@playwright/test";
import { parseCompareSpec } from "../../src/features/conversation/markdown-compare-parse";
import {
  parseChartSpec,
  chartSpecFromTable,
} from "../../src/features/conversation/markdown-chart-parse";
import {
  diffTargetPath,
  normalizeDiffSource,
} from "../../src/features/conversation/markdown-diff-parse";
import { parseWorkspaceMediaPath } from "../../src/features/conversation/markdown-media";
import {
  MAX_TABLE_COLUMNS,
  filterAndSortTable,
  isTabularJson,
  parseWorkspaceTable,
} from "../../src/features/conversation/workspace-table";

const WORKSPACE = "D:/Projects/Demo";

test("CSV and JSON tables parse, filter and sort rows", () => {
  const csv = parseWorkspaceTable(
    'name,note,tokens\n"beta, team","line one\nline two",20\nalpha,simple,100\ngamma,third,3\n',
    "data/results.csv",
  );
  expect(csv.columns).toEqual(["name", "note", "tokens"]);
  expect(csv.rows[0]).toEqual({ name: "beta, team", note: "line one\nline two", tokens: "20" });
  expect(filterAndSortTable(csv, "beta", null).map((row) => row.name)).toEqual(["beta, team"]);
  expect(
    filterAndSortTable(csv, "", { column: "tokens", direction: "asc" }).map((row) => row.tokens),
  ).toEqual(["3", "20", "100"]);
  expect(
    filterAndSortTable(csv, "", { column: "tokens", direction: "desc" }).map((row) => row.tokens),
  ).toEqual(["100", "20", "3"]);

  const json = parseWorkspaceTable(
    JSON.stringify([
      { name: "one", score: 2, nested: { ok: true } },
      { name: "two", score: 10 },
    ]),
    "data/items.json",
  );
  expect(json.columns).toEqual(["name", "score", "nested"]);
  expect(json.rows[1]).toEqual({ name: "two", score: "10", nested: "" });
  expect(json.rows[0]?.nested).toBe('{"ok":true}');
  expect(filterAndSortTable(json, "two", null)).toHaveLength(1);

  const keyValues = parseWorkspaceTable('{"answer":42,"items":[1,2]}', "config.json");
  expect(keyValues.columns).toEqual(["Key", "Value"]);
  expect(keyValues.rows[0]).toEqual({ Key: "answer", Value: "42" });
  expect(() => parseWorkspaceTable("name,value\nx,1", "notes.txt")).toThrow(/CSV/);

  const wideCsv = parseWorkspaceTable(
    `${Array.from({ length: 60 }, (_, index) => `col${index}`).join(",")}\n${Array.from(
      { length: 60 },
      (_, index) => index,
    ).join(",")}`,
    "wide.csv",
  );
  expect(wideCsv.columns).toHaveLength(MAX_TABLE_COLUMNS);
  expect(wideCsv.rows[0]?.col39).toBe("39");
  expect(wideCsv.rows[0]?.col40).toBeUndefined();
  expect(wideCsv.truncated).toBe(true);

  const wideJson = parseWorkspaceTable(
    JSON.stringify([
      Object.fromEntries(Array.from({ length: 60 }, (_, index) => [`field${index}`, index])),
    ]),
    "wide.json",
  );
  expect(wideJson.columns).toHaveLength(MAX_TABLE_COLUMNS);
  expect(wideJson.columns.at(-1)).toBe("field39");
  expect(wideJson.truncated).toBe(true);
});

test("tabular JSON detection accepts row arrays, rejects config objects and keeps parseWorkspaceTable key/value support", () => {
  expect(isTabularJson('[{"name":"alpha"}]')).toBe(true);
  expect(isTabularJson('{"items":[{"name":"alpha"}]}')).toBe(true);
  expect(isTabularJson("[]")).toBe(false);
  expect(isTabularJson('{"nested":{"enabled":true},"count":2}')).toBe(false);
  expect(isTabularJson('{"answer":42,"items":[1,2]}')).toBe(false);
  expect(isTabularJson("{not json")).toBe(false);
  // Explicit table parsing still supports key/value JSON objects.
  expect(parseWorkspaceTable('{"answer":42}', "config.json").columns).toEqual(["Key", "Value"]);
});

test("chart specs accept inline JSON and table-backed data and reject bad shapes", () => {
  const spec = parseChartSpec(
    JSON.stringify({
      type: "line",
      title: "Tokens",
      unit: " tok",
      labels: ["a", "b"],
      series: [{ name: "cloud", values: [10, 20] }],
    }),
  );
  expect(spec).toEqual({
    type: "line",
    title: "Tokens",
    unit: " tok",
    labels: ["a", "b"],
    series: [{ name: "cloud", values: [10, 20] }],
  });
  expect(() => parseChartSpec("{}")).toThrow(/values/);
  expect(() => parseChartSpec('{"labels":["a"],"values":[1],"type":"pie"}')).toThrow(/bar/);
  expect(() => parseChartSpec('{"labels":["a"],"values":[1],"series":[{"values":[1,2]}]}')).toThrow(
    /labels/,
  );
  expect(() =>
    parseChartSpec(
      JSON.stringify({
        labels: ["a"],
        series: Array.from({ length: 9 }, (_, index) => ({ name: `s${index}`, values: [1] })),
      }),
    ),
  ).toThrow(/series/);
  expect(() =>
    parseChartSpec(
      JSON.stringify({
        labels: Array.from({ length: 201 }, (_, index) => `l${index}`),
        values: [1],
      }),
    ),
  ).toThrow(/labels/);
  const unsafeColor = parseChartSpec(
    JSON.stringify({
      labels: ["a"],
      series: [{ name: "x", values: [1], color: "url(https://example.com/paint)" }],
    }),
  );
  expect(unsafeColor.series[0]?.color).toBeUndefined();

  const table = parseWorkspaceTable(
    "name,tokens,time\nalpha,100,5\nbeta,20,12\n",
    "data/results.csv",
  );
  const fromTable = chartSpecFromTable(table, "results.csv");
  expect(fromTable.type).toBe("bar");
  expect(fromTable.title).toBe("results.csv");
  expect(fromTable.labels).toEqual(["alpha", "beta"]);
  expect(fromTable.series.map((series) => series.name)).toEqual(["tokens", "time"]);

  const lateRows = Array.from(
    { length: 121 },
    (_, index) => `row${index},${index},${index === 120 ? "not-a-number" : index}`,
  );
  const lateTable = parseWorkspaceTable(`name,score,late\n${lateRows.join("\n")}\n`, "late.csv");
  expect(chartSpecFromTable(lateTable).series.map((series) => series.name)).toEqual([
    "score",
    "late",
  ]);
});

test("compare blocks and diff helpers validate workspace paths and snippets", () => {
  const compare = parseCompareSpec("assets/before.png | До\nassets/after.png | После\n", WORKSPACE);
  expect(compare).toEqual({
    ok: true,
    spec: {
      before: { path: "assets/before.png", label: "До" },
      after: { path: "assets/after.png", label: "После" },
    },
  });
  expect(parseCompareSpec("assets/before.png", WORKSPACE).ok).toBe(false);
  expect(parseCompareSpec("../outside.png\nassets/after.png", WORKSPACE).ok).toBe(false);
  expect(parseCompareSpec("https://example.com/a.png\nassets/after.png", WORKSPACE).ok).toBe(false);

  const simple = normalizeDiffSource("-old\n+new\nsame\n");
  expect(simple).toContain("@@ -1,2 +1,2 @@");
  expect(simple).toContain("-old");
  const unified = "--- a/src/app.ts\n+++ b/src/app.ts\n@@ -1 +1 @@\n-old\n+new\n";
  expect(normalizeDiffSource(unified)).toBe(unified);
  expect(diffTargetPath(unified)).toBe("src/app.ts");
  expect(diffTargetPath("-old\n+new")).toBeNull();

  expect(parseWorkspaceMediaPath("assets/demo.mp4", WORKSPACE)).toEqual({
    kind: "video",
    path: "assets/demo.mp4",
  });
  expect(parseWorkspaceMediaPath("assets/tone.wav", WORKSPACE)).toEqual({
    kind: "audio",
    path: "assets/tone.wav",
  });
  expect(parseWorkspaceMediaPath("assets/ui.png", WORKSPACE)).toEqual({
    kind: "image",
    path: "assets/ui.png",
  });
  expect(parseWorkspaceMediaPath("https://example.com/demo.mp4", WORKSPACE)).toBeNull();
});
