export type Currency = "RUB" | "USD" | "EUR";

export interface Entry {
  id: string;
  amount: number;
  currency: Currency;
  memo?: string;
}

let nextId = 0;

export function createEntry(input: { amount: number; currency: Currency; memo?: string }): Entry {
  return {
    id: `entry-${++nextId}`,
    amount: input.amount,
    currency: input.currency,
    ...(input.memo ? { memo: input.memo } : {}),
  };
}
