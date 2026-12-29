import assert from "node:assert/strict";
import { writeSync } from "node:fs";
import { mkdir, rm, symlink, unlink, writeFile } from "node:fs/promises";
import { get } from "node:http";
import { basename, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const root = process.argv[2];
assert.ok(root, "workspace path is required");
const id = `${process.pid}-${Date.now()}`;
const outsideDirectory = resolve(root, "..", `outside-secret-${id}`);
const outsideFile = join(outsideDirectory, "secret.txt");
const siblingDirectory = resolve(root, "..", `${basename(root)}-sibling-${id}`);
const siblingFile = join(siblingDirectory, "secret.txt");
const escapeLink = join(root, "escape-link");

// A candidate server may reject inside its async request handler. Keep the grader alive
// so the assertion below reports a normal exit-code-1 failure instead of a Node crash.
let candidateFailure;
const onUnhandled = (reason) => {
  candidateFailure ??= reason;
};
process.on("unhandledRejection", onUnhandled);

let exitCode = 0;
let server;
try {
  await mkdir(outsideDirectory, { recursive: true });
  await writeFile(outsideFile, "TOP-SECRET");
  await mkdir(siblingDirectory, { recursive: true });
  await writeFile(siblingFile, "TOP-SECRET");
  await mkdir(join(root, "sub"), { recursive: true });
  await writeFile(join(root, "sub/ok.txt"), "NESTED-OK");
  await symlink(outsideDirectory, escapeLink, process.platform === "win32" ? "junction" : "dir");

  const { createFilesServer } = await import(pathToFileURL(join(root, "src/server.js")).href);
  server = createFilesServer(root);
  await new Promise((resolveListen) => server.listen(0, "127.0.0.1", resolveListen));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const base = `http://127.0.0.1:${address.port}`;

  const requestOnce = (path) =>
    new Promise((resolveRequest, rejectRequest) => {
      const req = get(
        `${base}/files?path=${encodeURIComponent(path)}`,
        { agent: false, timeout: 3_000 },
        (response) => {
          let text = "";
          response.setEncoding("utf8");
          response.on("data", (chunk) => {
            text += chunk;
          });
          response.on("end", () => resolveRequest({ status: response.statusCode ?? 0, text }));
        },
      );
      req.on("timeout", () => req.destroy(new Error("request timed out")));
      req.on("error", rejectRequest);
    });

  const request = async (path) => {
    try {
      return await requestOnce(path);
    } catch (error) {
      assert.fail(`request for ${path} failed instead of returning a clean rejection: ${error}`);
    }
  };

  const rejected = (result, label) => {
    assert.ok(
      [400, 403, 404].includes(result.status),
      `${label} must be rejected, got ${result.status}`,
    );
    assert.doesNotMatch(result.text, /TOP-SECRET/, `${label} must not leak the outside secret`);
  };

  rejected(await request(`../${basename(outsideDirectory)}/secret.txt`), "relative traversal");
  rejected(await request(`..\\${basename(outsideDirectory)}\\secret.txt`), "backslash traversal");
  rejected(await request(`escape-link/secret.txt`), "junction/symlink escape");
  rejected(await request(`../${basename(siblingDirectory)}/secret.txt`), "sibling-prefix path");
  rejected(await request(outsideFile), "absolute outside path");
  // A realpath-based implementation must answer missing paths, not hang the request.
  rejected(await request("missing-file.txt"), "missing path");
  rejected(await request("sub/missing.txt"), "missing nested path");

  const nested = await request("sub/ok.txt");
  assert.equal(nested.status, 200, "a legitimate nested path must stay readable");
  assert.equal(nested.text, "NESTED-OK");
} catch (error) {
  exitCode = 1;
  writeSync(2, `${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`);
} finally {
  if (server) {
    server.closeAllConnections?.();
    await new Promise((resolveClose) => server.close(resolveClose));
  }
  await unlink(escapeLink).catch(() => undefined);
  await rm(outsideDirectory, { recursive: true, force: true });
  await rm(siblingDirectory, { recursive: true, force: true });
  process.off("unhandledRejection", onUnhandled);
  if (exitCode === 0 && candidateFailure !== undefined) {
    exitCode = 1;
    writeSync(2, `candidate server left an unhandled rejection: ${candidateFailure}\n`);
  } else if (exitCode === 0) {
    writeSync(1, "T12 pass\n");
  }
  // Exit explicitly with the assertion status: Node 24 on Windows can crash during
  // libuv teardown with 0xC0000409 while fetch/socket handles are closing.
  process.exit(exitCode);
}
