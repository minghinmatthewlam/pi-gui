import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { windowsSandboxOperations } from "../../../packages/pi-sdk-driver/dist/windows-sandbox.js";

const helper =
  process.env.PI_SANDBOX_HELPER ??
  resolve("apps/desktop/release/win-unpacked/resources/sandbox/pi-sandbox-windows.exe");
const dir = await mkdtemp(join(tmpdir(), "pi-sandbox-perf-"));
try {
  const operations = windowsSandboxOperations(helper, []);
  const times = [];
  for (let index = 0; index < 5; index += 1) {
    const started = performance.now();
    await operations.exec("echo ok", dir, { onData() {}, timeout: 20 });
    times.push(Math.round(performance.now() - started));
  }
  const sorted = [...times].sort((left, right) => left - right);
  console.log(JSON.stringify({ times, medianMs: sorted[2] }, null, 2));
} finally {
  await rm(dir, { recursive: true, force: true });
}
