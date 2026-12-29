import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { editRecoveryHintExtension } from "../dist/edit-recovery-hint.js";

type ToolResultEvent = {
  toolName: string;
  isError: boolean;
  content: { type: string; text?: string }[];
  input: Record<string, unknown>;
};
type ToolResultHandler = (
  event: ToolResultEvent,
  ctx: { model?: { baseUrl: string }; cwd: string },
) => Promise<{ content: unknown[] } | undefined>;

async function installHandler(): Promise<ToolResultHandler> {
  let handler: ToolResultHandler | undefined;
  const pi = {
    on: (event: string, candidate: unknown) => {
      if (event === "tool_result") handler = candidate as ToolResultHandler;
      return () => {};
    },
  };
  await editRecoveryHintExtension(pi as unknown as Parameters<typeof editRecoveryHintExtension>[0]);
  assert.ok(handler, "extension must register a tool_result handler");
  return handler;
}

const LOCAL_CTX = (cwd: string) => ({
  model: { baseUrl: "http://127.0.0.1:1234/v1" },
  cwd,
});

function editEvent(file: string, edits: unknown, message: string): ToolResultEvent {
  return {
    toolName: "edit",
    isError: true,
    content: [{ type: "text", text: message }],
    input: { path: file, edits },
  };
}

async function withTempFile(content: string, run: (file: string, dir: string) => Promise<void>) {
  const dir = await mkdtemp(path.join(tmpdir(), "pi-gui-edit-hint-"));
  const file = path.join(dir, "sample.txt");
  await writeFile(file, content);
  try {
    await run(file, dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

await test("appends the already-applied hint when the replacement text is present", async () => {
  await withTempFile("line1\nAPPLIED TEXT\nline3\n", async (file, dir) => {
    const handler = await installHandler();
    const result = await handler(
      editEvent(
        file,
        [{ oldText: "old stuff", newText: "APPLIED TEXT" }],
        `Could not find the exact text in sample.txt. The old text must match exactly.`,
      ),
      LOCAL_CTX(dir),
    );
    assert.ok(result);
    const parts = result.content as { type: string; text?: string }[];
    assert.equal(parts.length, 2);
    assert.match(parts[1].text ?? "", /already present in the file/);
    assert.match(parts[1].text ?? "", /Do not re-apply/);
  });
});

await test("leaves the error untouched when the replacement text is absent", async () => {
  await withTempFile("line1\nline2\n", async (file, dir) => {
    const handler = await installHandler();
    const result = await handler(
      editEvent(
        file,
        [{ oldText: "old stuff", newText: "never written" }],
        `Could not find the exact text in sample.txt. The old text must match exactly.`,
      ),
      LOCAL_CTX(dir),
    );
    assert.equal(result, undefined);
  });
});

await test("uses the failing index of a multi-edit error", async () => {
  await withTempFile("line1\nSECOND APPLIED TEXT\nline3\n", async (file, dir) => {
    const handler = await installHandler();
    const result = await handler(
      editEvent(
        file,
        [
          { oldText: "gone a", newText: "FIRST APPLIED TEXT" },
          { oldText: "gone b", newText: "SECOND APPLIED TEXT" },
        ],
        `Could not find edits[1] in sample.txt. The oldText must match exactly.`,
      ),
      LOCAL_CTX(dir),
    );
    assert.ok(result);
    const parts = result.content as { type: string; text?: string }[];
    assert.match(parts[1].text ?? "", /edits\[1\] replacement text/);
  });
});

await test("matches a CRLF file against LF replacement when the text is long enough", async () => {
  const long = "This replacement paragraph is long enough to allow the collapsed comparison path.";
  await withTempFile(`intro\r\n${long}\r\noutro\r\n`, async (file, dir) => {
    const handler = await installHandler();
    const result = await handler(
      editEvent(
        file,
        [{ oldText: "missing block", newText: long }],
        `Could not find the exact text in sample.txt. The old text must match exactly.`,
      ),
      LOCAL_CTX(dir),
    );
    assert.ok(result);
  });
});

await test("does not hint when oldText is still in the file (contradictory error)", async () => {
  await withTempFile("line1\nold stuff still here\nline3\n", async (file, dir) => {
    const handler = await installHandler();
    const result = await handler(
      editEvent(
        file,
        [{ oldText: "old stuff still here", newText: "old stuff still here" }],
        `Could not find the exact text in sample.txt. The old text must match exactly.`,
      ),
      LOCAL_CTX(dir),
    );
    assert.equal(result, undefined);
  });
});

await test("ignores non-edit results, successful results and cloud models", async () => {
  await withTempFile("APPLIED\n", async (file, dir) => {
    const handler = await installHandler();
    const appliedEvent = editEvent(
      file,
      [{ oldText: "old", newText: "APPLIED" }],
      "Could not find the exact text in sample.txt.",
    );
    assert.equal(await handler({ ...appliedEvent, toolName: "bash" }, LOCAL_CTX(dir)), undefined);
    assert.equal(await handler({ ...appliedEvent, isError: false }, LOCAL_CTX(dir)), undefined);
    assert.equal(
      await handler(appliedEvent, { model: { baseUrl: "https://api.example.com/v1" }, cwd: dir }),
      undefined,
    );
  });
});

await test("suggests the whitespace-insensitive match range when oldText is not found", async () => {
  const fileText = 'fn main() {\n    let value = 1;\n    println!("{value}");\n}\n';
  await withTempFile(fileText, async (file, dir) => {
    const handler = await installHandler();
    const result = await handler(
      editEvent(
        file,
        [
          {
            oldText: 'fn main() {\n  let value = 1;\n  println!("{value}");\n}',
            newText: "never applied",
          },
        ],
        "Could not find the exact text in sample.txt. The old text must match exactly.",
      ),
      LOCAL_CTX(dir),
    );
    assert.ok(result);
    const parts = result.content as { type: string; text?: string }[];
    assert.equal(parts.length, 2);
    assert.match(parts[1].text ?? "", /lines 1-4/i);
    assert.match(parts[1].text ?? "", /whitespace/i);
    assert.match(parts[1].text ?? "", /Re-read/i);
  });
});

await test("suggests a unique anchor line when the full oldText is stale", async () => {
  const fileText = "alpha\n    betaValue = 42\ngamma\ndelta\n";
  await withTempFile(fileText, async (file, dir) => {
    const handler = await installHandler();
    const result = await handler(
      editEvent(
        file,
        [{ oldText: "betaValue = 42\ngamma\nmissing line", newText: "never applied" }],
        "Could not find the exact text in sample.txt. The old text must match exactly.",
      ),
      LOCAL_CTX(dir),
    );
    assert.ok(result);
    const parts = result.content as { type: string; text?: string }[];
    assert.equal(parts.length, 2);
    assert.match(parts[1].text ?? "", /near line 2/i);
    assert.match(parts[1].text ?? "", /Re-read/i);
  });
});

await test("does not guess when oldText is unrelated to the file", async () => {
  await withTempFile("line1\nline2\n", async (file, dir) => {
    const handler = await installHandler();
    const result = await handler(
      editEvent(
        file,
        [
          {
            oldText: "a completely unrelated old block of text that is not in this file",
            newText: "never applied",
          },
        ],
        "Could not find the exact text in sample.txt. The old text must match exactly.",
      ),
      LOCAL_CTX(dir),
    );
    assert.equal(result, undefined);
  });
});

await test("keeps the original error text and the file unchanged", async () => {
  const original = "line1\nAPPLIED TEXT\nline3\n";
  await withTempFile(original, async (file, dir) => {
    const handler = await installHandler();
    const message = "Could not find the exact text in sample.txt.";
    const result = await handler(
      editEvent(file, [{ oldText: "old stuff", newText: "APPLIED TEXT" }], message),
      LOCAL_CTX(dir),
    );
    assert.ok(result);
    const parts = result.content as { type: string; text?: string }[];
    assert.equal((parts[0] as { text: string }).text, message);
    assert.equal(await readFile(file, "utf8"), original);
  });
});
