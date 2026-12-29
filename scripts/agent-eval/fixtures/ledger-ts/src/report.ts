import type { Entry } from "./ledger.ts";

export function formatEntry(entry: Entry): string {
  return `${entry.id}: ${entry.amount} ${entry.currency}`;
}

export function total(entries: readonly Entry[]): number {
  return entries.reduce((sum, entry) => sum + entry.amount, 0);
}
