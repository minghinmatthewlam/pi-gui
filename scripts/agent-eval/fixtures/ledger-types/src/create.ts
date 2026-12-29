import type { Entry } from "./types.ts";

export function create(id: string, amount: string): Entry {
  return { id, amount, currency: "RUB" };
}
