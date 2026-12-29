export type Currency = "RUB" | "USD" | "EUR";

export interface Entry {
  id: string;
  amount: number;
  currency: Currency;
}
