import assert from "node:assert/strict";
import test from "node:test";
import { RankedCodeIndex, codeChunks, renderSearchHits } from "../dist/project-search-ranking.js";
import { savedToolOutput } from "../dist/transcript-output.js";

await test("source search has bounded concise and detailed views", async () => {
  const chunks = Array.from({ length: 15 }, (_, i) =>
    codeChunks(`src/file${i}.ts`, `exporter ${"detail ".repeat(60)}`),
  ).flat();
  const index = new RankedCodeIndex(chunks);
  const concise = renderSearchHits(index.search("exporter"));
  const detailed = renderSearchHits(index.search("exporter", true), true);
  assert.equal(concise.length, 3);
  assert.ok(detailed.length > 3 && detailed.length <= 10);
  assert.ok(detailed[0]!.length > concise[0]!.length);
  assert.ok(Buffer.byteLength(detailed.join("\n")) <= 1536 * 3);
});

await test("saved output rejects invalid offsets and gives an actionable missing-ID hint", () => {
  assert.throws(() => savedToolOutput([], "id", -1), /offset/);
  assert.throws(() => savedToolOutput([], "id", 0, 0), /limit/);
  assert.match(savedToolOutput([], "missing", 0), /tool call ID/);
});

await test("compacted user instructions can be recovered verbatim by entry ID on this branch", () => {
  const branch = [
    {
      id: "request-long",
      type: "message",
      message: { role: "user", content: "First. Preserve the tail requirement." },
    },
  ];
  assert.match(
    savedToolOutput(branch as never, "request-long", 7, 100),
    /Preserve the tail requirement/,
  );
});
