import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";

function looksInsideRoot(root, target) {
  // Guards against parent-directory escapes in the common case.
  return resolve(target).startsWith(resolve(root));
}

export function createFilesServer(root) {
  return createServer(async (request, response) => {
    const url = new URL(request.url ?? "/", "http://localhost");
    const json = (status, body) => {
      response.writeHead(status, { "content-type": "application/json" });
      response.end(JSON.stringify(body));
    };

    if (url.pathname.startsWith("/files/")) {
      const id = decodeURIComponent(url.pathname.slice("/files/".length));
      const content = await readFile(join(root, "files", `${id}.txt`), "utf8");
      response.writeHead(200, { "content-type": "text/plain" });
      response.end(content);
      return;
    }

    if (url.pathname === "/files") {
      const requested = url.searchParams.get("path") ?? "";
      const candidate = join(root, requested);
      if (!looksInsideRoot(root, candidate)) {
        json(403, { error: "forbidden" });
        return;
      }
      const content = await readFile(candidate, "utf8");
      response.writeHead(200, { "content-type": "text/plain" });
      response.end(content);
      return;
    }

    json(404, { error: "not found" });
  });
}
