import assert from "node:assert/strict";
import test from "node:test";
import { writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { readSavedShellOutput, shellOutputReference } from "../dist/saved-shell-output.js";

await test("saved shell recovery detects changed bytes even when file size matches", async () => {
  const path = join(tmpdir(), `pi-gui-shell-${Date.now()}-${randomBytes(4).toString("hex")}.log`);
  await writeFile(path, "original");
  const details = { piGuiSavedOutput: shellOutputReference(path, "original") };
  assert.equal(await readSavedShellOutput(details), "original");
  await writeFile(path, "tampered");
  await assert.rejects(() => readSavedShellOutput(details), /missing or changed/);
  const missing = {
    piGuiSavedOutput: shellOutputReference(
      join(tmpdir(), `pi-gui-shell-${Date.now()}-${randomBytes(4).toString("hex")}.log`),
      "original",
    ),
  };
  await assert.rejects(() => readSavedShellOutput(missing));
});

await test("saved shell recovery rejects arbitrary paths and oversized references", async () => {
  for (const ref of [
    { version: 1, path: "C:/private/secret.txt", bytes: 12, sha256: "a".repeat(64) },
    {
      version: 1,
      path: "../pi-gui-shell-123-12345678.log",
      bytes: 3_000_000,
      sha256: "a".repeat(64),
    },
  ])
    await assert.rejects(() => readSavedShellOutput({ piGuiSavedOutput: ref }), /Invalid saved/);
  assert.equal(await readSavedShellOutput({ exitCode: 0 }), undefined);
});
