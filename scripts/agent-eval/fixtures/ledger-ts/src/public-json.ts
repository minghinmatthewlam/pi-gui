import type { Entry } from "./ledger.ts";

// The public JSON shape mirrors the Entry field names.
export function toPublicJson(entry: Entry): string {
  return JSON.stringify({ id: entry.id, amount: entry.amount, currency: entry.currency });
}
