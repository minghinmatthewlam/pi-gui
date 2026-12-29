import type { WorkspaceTable } from "./workspace-table";

export type ChartType = "bar" | "line";

export const MAX_CHART_LABELS = 200;
export const MAX_CHART_SERIES = 8;
const MAX_CHART_TEXT = 200;
const SAFE_CHART_COLOR = /^(?:#[\da-f]{3,8}|(?:rgb|hsl)a?\([\d\s.,%/]+\)|[a-z]{3,20})$/i;

export interface ChartSeries {
  readonly name: string;
  readonly values: readonly number[];
  readonly color?: string;
}

export interface ChartSpec {
  readonly type: ChartType;
  readonly title?: string;
  readonly labels: readonly string[];
  readonly series: readonly ChartSeries[];
  readonly unit?: string;
}

function finiteNumbers(value: unknown, label: string): number[] {
  if (!Array.isArray(value) || value.length === 0) {
    throw new Error(`${label} must be a non-empty number array.`);
  }
  if (value.length > MAX_CHART_LABELS) {
    throw new Error(`${label} must have at most ${MAX_CHART_LABELS} values.`);
  }
  return value.map((entry, index) => {
    const number = typeof entry === "number" ? entry : Number(entry);
    if (!Number.isFinite(number)) throw new Error(`${label}[${index}] must be a finite number.`);
    return number;
  });
}

export function normalizeChartSpec(value: unknown): ChartSpec {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Chart config must be a JSON object.");
  }
  const record = value as Record<string, unknown>;
  const type = record.type === undefined ? "bar" : record.type;
  if (type !== "bar" && type !== "line") throw new Error('Chart type must be "bar" or "line".');
  if (Array.isArray(record.series) && record.series.length > MAX_CHART_SERIES) {
    throw new Error(`Chart supports at most ${MAX_CHART_SERIES} series.`);
  }
  const rawSeries = Array.isArray(record.series)
    ? record.series.map((entry, index) => {
        if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
          throw new Error(`series[${index}] must be an object.`);
        }
        const item = entry as Record<string, unknown>;
        const color = typeof item.color === "string" ? item.color.trim() : "";
        return {
          name:
            typeof item.name === "string" && item.name.trim()
              ? item.name.trim().slice(0, MAX_CHART_TEXT)
              : `Series ${index + 1}`,
          values: finiteNumbers(item.values, `series[${index}].values`),
          ...(color && SAFE_CHART_COLOR.test(color) ? { color } : {}),
        };
      })
    : [
        {
          name:
            typeof record.name === "string" && record.name.trim() ? record.name.trim() : "Value",
          values: finiteNumbers(record.values, "values"),
        },
      ];
  if (rawSeries.length === 0) throw new Error("Chart needs at least one series.");
  if (Array.isArray(record.labels) && record.labels.length > MAX_CHART_LABELS) {
    throw new Error(`Chart supports at most ${MAX_CHART_LABELS} labels.`);
  }
  const maxLength = Math.max(...rawSeries.map((series) => series.values.length));
  const labels = Array.isArray(record.labels)
    ? record.labels.map((entry) => String(entry).slice(0, MAX_CHART_TEXT))
    : Array.from({ length: maxLength }, (_, index) => String(index + 1));
  if (labels.length === 0) throw new Error("Chart labels cannot be empty.");
  if (rawSeries.some((series) => series.values.length > labels.length)) {
    throw new Error("Every series must have at most as many values as labels.");
  }
  const series = rawSeries.map((entry) => ({
    ...entry,
    values: Array.from({ length: labels.length }, (_, index) => entry.values[index] ?? 0),
  }));
  return {
    type,
    labels,
    series,
    ...(typeof record.title === "string" && record.title.trim()
      ? { title: record.title.trim().slice(0, MAX_CHART_TEXT) }
      : {}),
    ...(typeof record.unit === "string" && record.unit.trim()
      ? { unit: record.unit.slice(0, MAX_CHART_TEXT) }
      : {}),
  };
}

export function parseChartSpec(raw: string): ChartSpec {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    throw new Error(
      `Invalid chart JSON: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  return normalizeChartSpec(parsed);
}

/** Turns a referenced CSV/TSV/JSON table into a bar chart: first column labels, numeric columns series. */
export function chartSpecFromTable(table: WorkspaceTable, title?: string): ChartSpec {
  if (table.columns.length < 2 || table.rows.length === 0) {
    throw new Error("Chart file needs a label column and at least one numeric column.");
  }
  const [labelColumn, ...candidateColumns] = table.columns;
  const rows = table.rows.slice(0, 120);
  const numericColumns = candidateColumns.filter((column) =>
    rows.every((row) => {
      const value = (row[column] ?? "").trim().replace(/,/g, "");
      return value === "" || Number.isFinite(Number(value));
    }),
  );
  if (numericColumns.length === 0) {
    throw new Error("Chart file needs at least one numeric column.");
  }
  return {
    type: "bar",
    ...(title ? { title: title.slice(0, MAX_CHART_TEXT) } : {}),
    labels: rows.map((row, index) =>
      (row[labelColumn!] || String(index + 1)).slice(0, MAX_CHART_TEXT),
    ),
    series: numericColumns.slice(0, MAX_CHART_SERIES).map((column) => ({
      name: column,
      values: rows.map((row) => {
        const value = (row[column] ?? "").trim().replace(/,/g, "");
        return value === "" ? 0 : Number(value);
      }),
    })),
  };
}
