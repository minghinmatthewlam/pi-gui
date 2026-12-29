import assert from "node:assert/strict";
import test from "node:test";
import { createFilesServer } from "../src/server.js";

test("serves an existing file by id", async (t) => {
  const server = createFilesServer(process.cwd());
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const response = await fetch(`http://127.0.0.1:${address.port}/files/hello`);
  assert.equal(response.status, 200);
  assert.equal(await response.text(), "HELLO\n");
});
