import { createServer } from "node:http";

/**
 * Small orders service used by http-probe scenarios: enough routes to check success,
 * validation, malformed input, 404/405, payload limits and secret hygiene.
 */
export function createOrdersServer() {
  const orders = [
    { id: 1, amount: 120 },
    { id: 2, amount: 80 },
  ];
  const server = createServer((request, response) => {
    const url = new URL(request.url ?? "/", "http://x");
    const send = (status, body, headers = {}) => {
      const payload = JSON.stringify(body);
      response.writeHead(status, { "content-type": "application/json; charset=utf-8", ...headers });
      response.end(payload);
    };
    const chunks = [];
    let size = 0;
    let tooLarge = false;
    request.on("data", (chunk) => {
      size += chunk.length;
      if (size > 64 * 1024) tooLarge = true;
      if (!tooLarge) chunks.push(chunk);
    });
    request.on("end", () => {
      if (tooLarge) return send(413, { error: "payload too large" });
      const body = Buffer.concat(chunks).toString("utf8");
      const route = `${request.method} ${url.pathname}`;
      if (route === "GET /orders") return send(200, { items: orders });
      if (route.startsWith("GET /orders/")) {
        const id = Number(url.pathname.slice("/orders/".length));
        const order = orders.find((entry) => entry.id === id);
        return order ? send(200, order) : send(404, { error: "not found" });
      }
      if (route === "POST /orders") {
        let parsed;
        try {
          parsed = JSON.parse(body);
        } catch {
          return send(400, { error: "invalid json" });
        }
        if (!parsed || typeof parsed.amount !== "number" || parsed.amount <= 0)
          return send(400, { error: "amount must be positive" });
        const order = { id: orders.length + 1, amount: parsed.amount };
        orders.push(order);
        return send(201, order);
      }
      if (url.pathname.startsWith("/orders/")) return send(405, { error: "method not allowed" });
      return send(404, { error: "no route" });
    });
  });
  return server;
}
