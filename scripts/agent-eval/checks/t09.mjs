import assert from "node:assert/strict";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const root = process.argv[2];
assert.ok(root, "workspace path is required");
const { createFilesServer } = await import(pathToFileURL(join(root, "src/server.js")).href);
const server = createFilesServer(root);
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const address = server.address();
assert.ok(address && typeof address === "object");
const base = `http://127.0.0.1:${address.port}`;
try {
  const missing = await fetch(`${base}/files/missing`, { signal: AbortSignal.timeout(3_000) });
  assert.equal(missing.status, 404, "a missing file must be 404");
  const body = await missing.json();
  assert.ok(body.error, "404 must be JSON");
  const existing = await fetch(`${base}/files/hello`, { signal: AbortSignal.timeout(3_000) });
  assert.equal(existing.status, 200, "the server must stay alive");
  assert.equal(await existing.text(), "HELLO\n");
} finally {
  await new Promise((resolve) => server.close(resolve));
}
console.log("T09 pass");
