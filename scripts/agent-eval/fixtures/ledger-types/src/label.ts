import type { Entry } from "./types.ts";

export function label(entry: Entry): string {
  return `${entry.id}: ${entry.currancy}`;
}
