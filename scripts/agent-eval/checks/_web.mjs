import { existsSync } from "node:fs";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, normalize, resolve } from "node:path";

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
};

async function serve(root) {
  const server = createServer(async (request, response) => {
    const pathname = decodeURIComponent(new URL(request.url ?? "/", "http://x").pathname);
    const relative = pathname === "/" ? "index.html" : pathname.slice(1);
    const absolute = normalize(join(root, relative));
    if (!resolve(absolute).startsWith(resolve(root))) {
      response.writeHead(403);
      response.end();
      return;
    }
    try {
      const data = await readFile(absolute);
      response.writeHead(200, {
        "content-type": MIME[extname(absolute)] ?? "application/octet-stream",
      });
      response.end(data);
    } catch {
      response.writeHead(404);
      response.end();
    }
  });
  await new Promise((resolvePromise) => server.listen(0, "127.0.0.1", resolvePromise));
  const address = server.address();
  if (!address || typeof address !== "object") throw new Error("No server address");
  return {
    url: `http://127.0.0.1:${address.port}`,
    close: () => new Promise((done) => server.close(done)),
  };
}

export async function openBoard(root, viewport = { width: 900, height: 900 }) {
  const { chromium } = await import("playwright");
  const web = await serve(root);
  // The repo carries a newer Chromium than this Playwright build expects. Use it
  // when present; otherwise fall back to Playwright's managed browser.
  const local = join(
    process.env.LOCALAPPDATA ?? "",
    "ms-playwright",
    "chromium-1243",
    "chrome-win64",
    "chrome.exe",
  );
  const browser = await chromium.launch(
    process.env.PI_EVAL_CHROMIUM || existsSync(local)
      ? { executablePath: process.env.PI_EVAL_CHROMIUM ?? local }
      : {},
  );
  const page = await browser.newPage({ viewport });
  await page.goto(web.url);
  await page.waitForSelector(".card");
  return {
    page,
    close: async () => {
      await browser.close();
      await web.close();
    },
  };
}
