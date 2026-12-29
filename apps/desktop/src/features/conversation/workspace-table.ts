export const MAX_TABLE_ROWS = 5000;
export const MAX_TABLE_COLUMNS = 40;
const MAX_CELL_CHARS = 1000;
const JSON_TABLE_ARRAY_KEYS = ["rows", "data", "items", "results"] as const;

export interface WorkspaceTable {
  readonly columns: readonly string[];
  readonly rows: readonly Record<string, string>[];
  readonly totalRows: number;
  readonly truncated: boolean;
}

export interface TableSort {
  readonly column: string;
  readonly direction: "asc" | "desc";
}

function cellText(value: unknown): string {
  if (value === null || value === undefined) return "";
  let text: string;
  if (typeof value === "string") text = value;
  else if (typeof value === "number" || typeof value === "boolean" || typeof value === "bigint")
    text = String(value);
  else {
    try {
      text = JSON.stringify(value) ?? "";
    } catch {
      text = String(value);
    }
  }
  return text.length > MAX_CELL_CHARS ? `${text.slice(0, MAX_CELL_CHARS)}…` : text;
}

function detectDelimiter(headerLine: string): string {
  const counts = new Map([
    [",", 0],
    ["\t", 0],
    [";", 0],
  ]);
  let quoted = false;
  for (const character of headerLine) {
    if (character === '"') quoted = !quoted;
    else if (!quoted && counts.has(character))
      counts.set(character, (counts.get(character) ?? 0) + 1);
  }
  return [...counts.entries()].sort((left, right) => right[1] - left[1])[0]?.[0] ?? ",";
}

function parseDelimitedRows(text: string): string[][] {
  const source = text.replace(/^\uFEFF/, "");
  const firstLine = source.split(/\r?\n/, 1)[0] ?? "";
  const delimiter = detectDelimiter(firstLine);
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  const finishRow = () => {
    row.push(field);
    field = "";
    if (row.some((cell) => cell.length > 0)) rows.push(row);
    row = [];
  };
  for (let index = 0; index < source.length; index += 1) {
    const character = source[index] ?? "";
    if (quoted) {
      if (character === '"') {
        if (source[index + 1] === '"') {
          field += '"';
          index += 1;
        } else {
          quoted = false;
        }
      } else {
        field += character;
      }
      continue;
    }
    if (character === '"') {
      quoted = true;
    } else if (character === delimiter) {
      row.push(field);
      field = "";
    } else if (character === "\n") {
      finishRow();
    } else if (character !== "\r") {
      field += character;
    }
  }
  if (field.length > 0 || row.length > 0) finishRow();
  return rows;
}

function normalizeColumns(rawHeader: readonly string[], width: number): string[] {
  const columns: string[] = [];
  const used = new Map<string, number>();
  for (let index = 0; index < width; index += 1) {
    const base = (rawHeader[index] ?? "").trim() || `Column ${index + 1}`;
    const count = (used.get(base) ?? 0) + 1;
    used.set(base, count);
    columns.push(count === 1 ? base : `${base} (${count})`);
  }
  return columns;
}

function tableFromMatrix(matrix: readonly (readonly unknown[])[]): WorkspaceTable {
  const headerRow = matrix[0];
  if (!headerRow) return { columns: [], rows: [], totalRows: 0, truncated: false };
  let width = Math.min(headerRow.length, MAX_TABLE_COLUMNS);
  let columnsTruncated = headerRow.length > MAX_TABLE_COLUMNS;
  for (const row of matrix) {
    if (row.length > MAX_TABLE_COLUMNS) columnsTruncated = true;
    if (row.length > width) width = Math.min(row.length, MAX_TABLE_COLUMNS);
  }
  const header = headerRow.slice(0, width).map(cellText);
  const columns = normalizeColumns(header, width);
  const dataRows = matrix.slice(1);
  const truncated = dataRows.length > MAX_TABLE_ROWS || columnsTruncated;
  const rows = dataRows.slice(0, MAX_TABLE_ROWS).map((raw) => {
    const row: Record<string, string> = {};
    for (const [index, column] of columns.entries()) row[column] = cellText(raw[index]);
    return row;
  });
  return { columns, rows, totalRows: dataRows.length, truncated };
}

function tableFromArray(value: readonly unknown[]): WorkspaceTable {
  if (value.length === 0) return { columns: [], rows: [], totalRows: 0, truncated: false };
  const objects = value.every(
    (entry) => entry !== null && typeof entry === "object" && !Array.isArray(entry),
  );
  if (objects) {
    const columns: string[] = [];
    const seen = new Set<string>();
    let columnsTruncated = false;
    for (const entry of value.slice(0, MAX_TABLE_ROWS)) {
      for (const key of Object.keys(entry as Record<string, unknown>)) {
        if (seen.has(key)) continue;
        seen.add(key);
        if (columns.length >= MAX_TABLE_COLUMNS) {
          columnsTruncated = true;
          continue;
        }
        columns.push(key);
      }
    }
    const truncated = value.length > MAX_TABLE_ROWS || columnsTruncated;
    const rows = value.slice(0, MAX_TABLE_ROWS).map((entry) => {
      const record = entry as Record<string, unknown>;
      const row: Record<string, string> = {};
      for (const column of columns) row[column] = cellText(record[column]);
      return row;
    });
    return { columns, rows, totalRows: value.length, truncated };
  }
  if (value.every((entry) => Array.isArray(entry))) {
    return tableFromMatrix(value as unknown[][]);
  }
  return {
    columns: ["Value"],
    rows: value.slice(0, MAX_TABLE_ROWS).map((entry) => ({ Value: cellText(entry) })),
    totalRows: value.length,
    truncated: value.length > MAX_TABLE_ROWS,
  };
}

function parseJsonTable(content: string): WorkspaceTable {
  let parsed: unknown;
  try {
    parsed = JSON.parse(content.replace(/^\uFEFF/, ""));
  } catch (error) {
    throw new Error(`Invalid JSON: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (Array.isArray(parsed)) return tableFromArray(parsed);
  if (parsed && typeof parsed === "object") {
    const record = parsed as Record<string, unknown>;
    const keys = Object.keys(record);
    if (keys.length === 1) {
      const key = keys[0] ?? "";
      if (
        (JSON_TABLE_ARRAY_KEYS as readonly string[]).includes(key) &&
        Array.isArray(record[key])
      ) {
        return tableFromArray(record[key] as unknown[]);
      }
    }
    const entries = Object.entries(record);
    return {
      columns: ["Key", "Value"],
      rows: entries.slice(0, MAX_TABLE_ROWS).map(([key, value]) => ({
        Key: key,
        Value: cellText(value),
      })),
      totalRows: entries.length,
      truncated: entries.length > MAX_TABLE_ROWS,
    };
  }
  return {
    columns: ["Value"],
    rows: [{ Value: cellText(parsed) }],
    totalRows: 1,
    truncated: false,
  };
}

/**
 * Whether JSON content is shaped like a data table (a non-empty array or a single
 * rows/data/items/results array wrapper). Arbitrary config objects stay hidden from
 * automatic chat table cards while parseWorkspaceTable still supports them explicitly.
 */
export function isTabularJson(content: string): boolean {
  let parsed: unknown;
  try {
    parsed = JSON.parse(content.replace(/^\uFEFF/, ""));
  } catch {
    return false;
  }
  if (Array.isArray(parsed)) return parsed.length > 0;
  if (!parsed || typeof parsed !== "object") return false;
  const record = parsed as Record<string, unknown>;
  const keys = Object.keys(record);
  if (keys.length !== 1) return false;
  const key = keys[0] ?? "";
  return (
    (JSON_TABLE_ARRAY_KEYS as readonly string[]).includes(key) &&
    Array.isArray(record[key]) &&
    (record[key] as unknown[]).length > 0
  );
}

/** Builds a bounded table from a referenced CSV/TSV/JSON workspace file. */
export function parseWorkspaceTable(content: string, filePath: string): WorkspaceTable {
  if (/\.json$/i.test(filePath)) return parseJsonTable(content);
  if (!/\.(?:csv|tsv)$/i.test(filePath)) {
    throw new Error("Only CSV, TSV and JSON files can be shown as tables.");
  }
  return tableFromMatrix(parseDelimitedRows(content));
}

function numericValue(value: string): number | null {
  const trimmed = value.trim();
  if (!trimmed) return null;
  const parsed = Number(trimmed.replace(/,/g, ""));
  return Number.isFinite(parsed) ? parsed : null;
}

export function filterAndSortTable(
  table: WorkspaceTable,
  query: string,
  sort: TableSort | null,
): readonly Record<string, string>[] {
  const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const filtered = terms.length
    ? table.rows.filter((row) => {
        const haystack = table.columns
          .map((column) => row[column] ?? "")
          .join("\n")
          .toLowerCase();
        return terms.every((term) => haystack.includes(term));
      })
    : table.rows;
  if (!sort) return filtered;
  const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });
  return [...filtered].sort((left, right) => {
    const leftValue = left[sort.column] ?? "";
    const rightValue = right[sort.column] ?? "";
    if (!leftValue && !rightValue) return 0;
    if (!leftValue) return 1;
    if (!rightValue) return -1;
    const leftNumber = numericValue(leftValue);
    const rightNumber = numericValue(rightValue);
    const comparison =
      leftNumber !== null && rightNumber !== null
        ? leftNumber - rightNumber
        : collator.compare(leftValue, rightValue);
    return sort.direction === "desc" ? -comparison : comparison;
  });
}
