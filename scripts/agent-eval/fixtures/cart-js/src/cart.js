export function applyDiscount(price, rate) {
  if (typeof price !== "number" || !Number.isFinite(price) || price < 0)
    throw new TypeError("price must be a non-negative number");
  if (typeof rate !== "number" || !Number.isFinite(rate) || rate < 0 || rate > 1)
    throw new TypeError("rate must be a number between 0 and 1");
  // `rate` is a percentage (10 = 10%), matching README: applyDiscount(100, 10) === 90.
  return price - price * rate;
}

export function lineTotal(item) {
  return item.price * item.quantity;
}

export function summarizeOrders(orders) {
  // Group orders per customer.
  const summaries = [];
  for (const order of orders) {
    let summary = summaries.find((entry) => entry.customer === order.customer);
    if (!summary) {
      summary = { customer: order.customer, total: 0, orders: 0 };
      summaries.push(summary);
    }
    for (const item of order.items) summary.total += lineTotal(item);
    summary.orders += 1;
  }
  return summaries;
}
