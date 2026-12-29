import { parseWorkspaceImagePath } from "./markdown-media";

export interface CompareSide {
  readonly path: string;
  readonly label: string;
}

export interface CompareSpec {
  readonly before: CompareSide;
  readonly after: CompareSide;
}

export type CompareParseResult =
  | { readonly ok: true; readonly spec: CompareSpec }
  | { readonly ok: false; readonly error: string };

/**
 * Parses a fenced compare block. Two non-empty lines name workspace images, optionally
 * followed by `| label`: before on the first line, after on the second.
 */
export function parseCompareSpec(code: string, workspacePath: string | null): CompareParseResult {
  const lines = code
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  if (lines.length !== 2) {
    return { ok: false, error: "compare needs two lines: before image and after image." };
  }
  const sides: CompareSide[] = [];
  const defaults = ["Before", "After"];
  for (const [index, line] of lines.entries()) {
    const separator = line.indexOf("|");
    const rawPath = (separator >= 0 ? line.slice(0, separator) : line).trim();
    const label = (separator >= 0 ? line.slice(separator + 1) : "").trim() || defaults[index]!;
    const imagePath = parseWorkspaceImagePath(rawPath, workspacePath);
    if (!imagePath) {
      return { ok: false, error: `Invalid workspace image path: ${rawPath || "(empty)"}` };
    }
    sides.push({ path: imagePath, label });
  }
  return { ok: true, spec: { before: sides[0]!, after: sides[1]! } };
}
