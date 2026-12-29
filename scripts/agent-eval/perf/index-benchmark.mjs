import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { ProjectSearchIndex } from "../../../packages/pi-sdk-driver/dist/project-search-index.js";

const root = await mkdtemp(join(tmpdir(), "pi-index-perf-"));
const files = 4_000;
try {
  const body = "export function helper() { return 'ordinary line'; }\n";
  const writes = [];
  for (let index = 0; index < files; index += 1) {
    const folder = join(root, `group-${index % 20}`);
    if (index < 20) await mkdir(folder, { recursive: true });
    const text = index === files - 1 ? `${body}// needle-marker\n` : body;
    writes.push(writeFile(join(folder, `file-${index}.ts`), text));
    if (writes.length === 200) {
      await Promise.all(writes);
      writes.length = 0;
    }
  }
  await Promise.all(writes);

  const indexStore = new ProjectSearchIndex(root, { maxFiles: 4_000 });
  const coldStart = performance.now();
  const cold = await indexStore.search("needle-marker", { force: true });
  const coldMs = Math.round(performance.now() - coldStart);
  const warmStart = performance.now();
  const warm = await indexStore.search("needle-marker");
  const warmMs = Math.round(performance.now() - warmStart);

  console.log(
    JSON.stringify(
      {
        files,
        coldMs,
        warmMs,
        coldHits: cold.hits.length,
        warmHits: warm.hits.length,
        indexedFiles: cold.stats.files,
        skippedFiles: cold.stats.skippedFiles,
        partial: cold.stats.partial,
      },
      null,
      2,
    ),
  );
} finally {
  await rm(resolve(root), { recursive: true, force: true });
}
