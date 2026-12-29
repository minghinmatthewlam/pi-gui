export function toolFilePath(input: unknown): string {
  if (typeof input === "object" && input !== null) {
    const record = input as Record<string, unknown>;
    const path = record.file_path ?? record.filePath ?? record.path ?? record.filename;
    if (typeof path === "string") {
      return path;
    }
  }
  return "";
}

/** Visible line range of a read call, so repeated reads of one path stay distinguishable. */
export function readRangeLabel(input: unknown): string | undefined {
  if (typeof input !== "object" || input === null) return undefined;
  const record = input as Record<string, unknown>;
  const offset =
    typeof record.offset === "number" && Number.isFinite(record.offset) ? record.offset : undefined;
  const limit =
    typeof record.limit === "number" && Number.isFinite(record.limit) && record.limit > 0
      ? record.limit
      : undefined;
  if (offset === undefined && limit === undefined) return undefined;
  const from = offset ?? 1;
  return limit === undefined ? `${from}+` : `${from}–${from + limit - 1}`;
}
