import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import { run } from "./launcher.mjs";

const desktop = fileURLToPath(new URL("..", import.meta.url));
const args = process.argv.slice(2).filter((arg) => arg !== "--");
const noBuild = args.includes("--no-build");
const pnpm = process.env.npm_execpath;
const command = pnpm ? process.execPath : "pnpm";
const prefix = pnpm ? [pnpm] : [];
try {
  if (!noBuild) await run(command, [...prefix, "build"], desktop);
  await run(
    command,
    [
      ...prefix,
      "exec",
      "playwright",
      "test",
      "-c",
      "apps/desktop/playwright.config.ts",
      ...args.filter((arg) => arg !== "--no-build"),
    ],
    resolve(desktop, "../.."),
  );
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
