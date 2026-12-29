import assert from "node:assert/strict";
import test from "node:test";
import fsp from "node:fs/promises";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { join, resolve } from "node:path";
import { ProjectSearchIndex } from "../dist/project-search-index.js";
import { searchProjectLiteral } from "../dist/project-search-literal.js";

await test("index overlaps metadata waits with a bounded window while preserving ordered coverage", async (t) => {
  const parent = resolve(".artifacts/tool-performance-2026-12-12/metadata-fixtures");
  await fsp.mkdir(parent, { recursive: true });
  const root = await fsp.mkdtemp(join(parent, "bounded-"));
  await fsp.mkdir(join(root, ".git"));
  for (let i = 0; i < 32; i++)
    await fsp.writeFile(
      join(root, `file-${String(i).padStart(2, "0")}.ts`),
      `export const marker${i} = 'sharedNeedle';\n`,
    );
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let started!: () => void;
  const firstStarted = new Promise<void>((resolve) => {
    started = resolve;
  });
  let issued = 0;
  const original = fsp.lstat;
  t.mock.method(fsp, "lstat", async (...args: Parameters<typeof original>) => {
    if (String(args[0]).includes("file-")) {
      issued++;
      if (String(args[0]).endsWith("file-00.ts")) {
        started();
        await gate;
      }
    }
    return original(...args);
  });
  syncBuiltinESMExports();
  try {
    const pending = new ProjectSearchIndex(root, { persist: false }).search("sharedNeedle");
    await firstStarted;
    const observed = issued;
    release();
    const result = await pending;
    assert.ok(observed > 1, "metadata must overlap rather than serialize every filesystem wait");
    assert.ok(observed <= 8, "the index must not queue the entire workspace at once");
    assert.equal(result.stats.files, 32);
    assert.equal(result.stats.partial, false);
    assert.equal(result.stats.updatedFiles, 32);
  } finally {
    release();
    t.mock.restoreAll();
    syncBuiltinESMExports();
  }
});

for (const external of [false, true]) {
  await test(`literal scan ${external ? "propagates user cancellation" : "reports an internal deadline as partial coverage"}`, async (t) => {
    const parent = resolve(".artifacts/tool-performance-2026-12-12/metadata-fixtures");
    await fsp.mkdir(parent, { recursive: true });
    const root = await fsp.mkdtemp(join(parent, "deadline-"));
    await fsp.mkdir(join(root, ".git"));
    for (let i = 0; i < 16; i++)
      await fsp.writeFile(
        join(root, `file-${String(i).padStart(2, "0")}.ts`),
        i === 0 ? "literalNeedle\n" : "ordinary text\n",
      );
    const deadline = new AbortController();
    const user = new AbortController();
    const originalTimeout = AbortSignal.timeout;
    t.mock.method(AbortSignal, "timeout", (ms: number) =>
      ms === 5000 ? deadline.signal : originalTimeout(ms),
    );
    const original = fs.createReadStream;
    // Expire only after the first read window has been consumed, independently of metadata prefetch.
    t.mock.method(fs, "createReadStream", (...args: Parameters<typeof original>) => {
      if (String(args[0]).endsWith("file-08.ts")) {
        if (external) user.abort();
        else deadline.abort(new DOMException("Budget expired", "TimeoutError"));
        throw external ? user.signal.reason : deadline.signal.reason;
      }
      return original(...args);
    });
    syncBuiltinESMExports();
    try {
      const pending = searchProjectLiteral(root, "literalNeedle", user.signal);
      if (external) await assert.rejects(pending, /abort/i);
      else {
        await assert.doesNotReject(async () => {
          const result = await pending;
          assert.equal(result.partial, true);
          assert.equal((result as { timedOut?: boolean }).timedOut, true);
          assert.deepEqual(
            result.hits.map((hit) => hit.path),
            ["file-00.ts"],
          );
        });
      }
    } finally {
      t.mock.restoreAll();
      syncBuiltinESMExports();
    }
  });
}

await test("literal fallback overlaps bounded file waits without changing the first ten matches", async (t) => {
  const parent = resolve(".artifacts/tool-performance-2026-12-12/metadata-fixtures");
  await fsp.mkdir(parent, { recursive: true });
  const root = await fsp.mkdtemp(join(parent, "literal-"));
  await fsp.mkdir(join(root, ".git"));
  for (let i = 0; i < 32; i++)
    await fsp.writeFile(join(root, `file-${String(i).padStart(2, "0")}.ts`), "literalNeedle\n");
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let started!: () => void;
  const firstStarted = new Promise<void>((resolve) => {
    started = resolve;
  });
  let issued = 0;
  const original = fsp.lstat;
  t.mock.method(fsp, "lstat", async (...args: Parameters<typeof original>) => {
    if (String(args[0]).includes("file-")) {
      issued++;
      if (String(args[0]).endsWith("file-00.ts")) {
        started();
        await gate;
      }
    }
    return original(...args);
  });
  syncBuiltinESMExports();
  try {
    const pending = searchProjectLiteral(root, "literalNeedle");
    await firstStarted;
    const observed = issued;
    release();
    const result = await pending;
    assert.ok(observed > 1, "literal scan must overlap independent filesystem waits");
    assert.ok(observed <= 8, "literal scan must not queue the entire tree");
    assert.deepEqual(
      result.hits.map((hit) => hit.path),
      Array.from({ length: 10 }, (_, i) => `file-${String(i).padStart(2, "0")}.ts`),
    );
    assert.ok(result.hits.every((hit) => hit.line === 1));
    assert.equal(result.partial, true);
  } finally {
    release();
    t.mock.restoreAll();
    syncBuiltinESMExports();
  }
});

await test("literal scan settles every opened stream before returning its result", async (t) => {
  const parent = resolve(".artifacts/tool-performance-2026-12-12/metadata-fixtures");
  await fsp.mkdir(parent, { recursive: true });
  const root = await fsp.mkdtemp(join(parent, "stream-close-"));
  await fsp.mkdir(join(root, ".git"));
  for (let i = 0; i < 32; i++)
    await fsp.writeFile(
      join(root, `file-${String(i).padStart(2, "0")}.ts`),
      "closeNeedle\n" + "ordinary padding\n".repeat(100),
    );
  const streams: fs.ReadStream[] = [];
  const original = fs.createReadStream;
  t.mock.method(fs, "createReadStream", (...args: Parameters<typeof original>) => {
    const stream = original(...args);
    streams.push(stream);
    return stream;
  });
  syncBuiltinESMExports();
  try {
    const result = await searchProjectLiteral(root, "closeNeedle");
    assert.equal(result.hits.length, 10);
    assert.ok(streams.length <= 16);
    assert.ok(
      streams.every((s) => s.closed),
      "returning a result must settle the current stream window",
    );
  } finally {
    t.mock.restoreAll();
    syncBuiltinESMExports();
  }
});

await test("index bounds source allocation when a file grows after metadata inspection", async (t) => {
  const parent = resolve(".artifacts/tool-performance-2026-12-12/metadata-fixtures");
  await fsp.mkdir(parent, { recursive: true });
  const root = await fsp.mkdtemp(join(parent, "growth-"));
  await fsp.mkdir(join(root, ".git"));
  const file = join(root, "grow.ts");
  await fsp.writeFile(file, "ordinary\n".repeat(20));
  const original = fsp.lstat;
  let grown = false;
  t.mock.method(fsp, "lstat", async (...args: Parameters<typeof original>) => {
    const info = await original(...args);
    if (String(args[0]) === file && !grown) {
      grown = true;
      await fsp.writeFile(file, "growthNeedle\n" + "x".repeat(3 * 1024 * 1024));
    }
    return info;
  });
  syncBuiltinESMExports();
  try {
    const result = await new ProjectSearchIndex(root, { persist: false }).search("growthNeedle");
    assert.equal(result.stats.partial, true);
    assert.equal(result.hits.length, 0);
    assert.ok(
      result.stats.bytesRead <= 200 * 1024,
      "metadata growth must not allocate/read an unbounded body",
    );
  } finally {
    t.mock.restoreAll();
    syncBuiltinESMExports();
  }
});

await test("cold index overlaps at most eight bounded source opens and keeps full coverage", async (t) => {
  const parent = resolve(".artifacts/tool-performance-2026-12-12/metadata-fixtures");
  await fsp.mkdir(parent, { recursive: true });
  const root = await fsp.mkdtemp(join(parent, "cold-read-"));
  await fsp.mkdir(join(root, ".git"));
  for (let i = 0; i < 32; i++)
    await fsp.writeFile(
      join(root, `file-${String(i).padStart(2, "0")}.ts`),
      `export const coldNeedle${i} = 1;\n`,
    );
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let started!: () => void;
  const firstStarted = new Promise<void>((resolve) => {
    started = resolve;
  });
  let issued = 0;
  const original = fsp.open;
  const handles: Awaited<ReturnType<typeof fsp.open>>[] = [];
  t.mock.method(fsp, "open", async (...args: Parameters<typeof original>) => {
    if (String(args[0]).endsWith(".ts")) {
      issued++;
      if (String(args[0]).endsWith("file-00.ts")) {
        started();
        await gate;
      }
    }
    const handle = await original(...args);
    handles.push(handle);
    return handle;
  });
  syncBuiltinESMExports();
  try {
    const index = new ProjectSearchIndex(root, { persist: false });
    const pending = index.search("coldNeedle31");
    await firstStarted;
    const observed = issued;
    release();
    const result = await pending;
    assert.ok(observed > 1, "cold bodies must overlap rather than serialize every open/read/close");
    assert.ok(observed <= 8, "only one bounded source window may start");
    assert.equal(result.stats.files, 32);
    assert.equal(result.stats.partial, false);
    assert.equal(result.hits[0]?.path, "file-31.ts");
    assert.ok(
      handles.every((handle) => handle.fd === -1),
      "all source handles close before return",
    );
    const count = issued;
    assert.equal((await index.search("coldNeedle31")).stats.bytesRead, 0);
    assert.equal(issued, count, "warm metadata reuse must not open source bodies");
  } finally {
    release();
    t.mock.restoreAll();
    syncBuiltinESMExports();
  }
});

await test("cancelling cold source preparation closes its read window before the next search", async (t) => {
  const parent = resolve(".artifacts/tool-performance-2026-12-12/metadata-fixtures");
  await fsp.mkdir(parent, { recursive: true });
  const root = await fsp.mkdtemp(join(parent, "cold-abort-"));
  await fsp.mkdir(join(root, ".git"));
  for (let i = 0; i < 16; i++)
    await fsp.writeFile(join(root, `file-${i}.ts`), "export const coldAbortNeedle = true;\n");
  const controller = new AbortController();
  const handles: Awaited<ReturnType<typeof fsp.open>>[] = [];
  const original = fsp.open;
  t.mock.method(fsp, "open", async (...args: Parameters<typeof original>) => {
    const handle = await original(...args);
    handles.push(handle);
    controller.abort();
    return handle;
  });
  syncBuiltinESMExports();
  const index = new ProjectSearchIndex(root, { persist: false });
  try {
    await assert.rejects(
      index.search("coldAbortNeedle", {
        signal: controller.signal,
      }),
      /abort/i,
    );
    // Public cancellation is prompt even for queued work. The next search waits
    // for the active job to settle, without opening new handles through this mock.
    t.mock.restoreAll();
    syncBuiltinESMExports();
    const recovered = await index.search("coldAbortNeedle");
    assert.equal(recovered.stats.files, 16);
    assert.ok(handles.length > 0 && handles.length <= 8);
    assert.ok(
      handles.every((handle) => handle.fd === -1),
      "abort must settle all opened descriptors",
    );
  } finally {
    t.mock.restoreAll();
    syncBuiltinESMExports();
  }
});
