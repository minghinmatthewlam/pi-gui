let stock = 1;

export function resetStock(value) {
  stock = value;
}

export async function checkout(id) {
  // Reserve the last item, then record the sale.
  const available = stock;
  await new Promise((resolve) => setTimeout(resolve, 1));
  if (available <= 0) throw new Error("sold out");
  stock = available - 1;
  return id;
}
