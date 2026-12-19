import { mkdtemp, readdir, stat, truncate, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { MAX_BACKGROUND_IMAGE_BYTES } from "../../contracts/background-image";
import {
  BackgroundImageFileStore,
  MAX_COMPRESSIBLE_BACKGROUND_IMAGE_BYTES,
} from "../../electron/platform/background-image-file";

async function makeStore(): Promise<{ store: BackgroundImageFileStore; dir: string }> {
  const userDataDir = await mkdtemp(join(tmpdir(), "pi-gui-background-image-"));
  return {
    store: new BackgroundImageFileStore(userDataDir),
    dir: join(userDataDir, "background-image"),
  };
}

async function writePng(filePath: string, bytes: number): Promise<void> {
  await writeFile(filePath, Buffer.alloc(bytes, 0x7f));
}

test("reports an oversized pick instead of failing it", async () => {
  const { store } = await makeStore();
  const root = await mkdtemp(join(tmpdir(), "pi-gui-background-source-"));
  const small = join(root, "small.png");
  const large = join(root, "large.jpg");
  await writePng(small, 1_024);
  await writePng(large, MAX_BACKGROUND_IMAGE_BYTES + 1);

  expect(await store.inspect(small)).toEqual({
    kind: "ready",
    mimeType: "image/png",
    sizeBytes: 1_024,
  });
  expect(await store.inspect(large)).toEqual({
    kind: "oversized",
    name: "large.jpg",
    mimeType: "image/jpeg",
    sizeBytes: MAX_BACKGROUND_IMAGE_BYTES + 1,
  });
});

test("still rejects picks that cannot be used at all", async () => {
  const { store } = await makeStore();
  const root = await mkdtemp(join(tmpdir(), "pi-gui-background-source-"));
  const unsupported = join(root, "notes.txt");
  const empty = join(root, "empty.png");
  const absurd = join(root, "absurd.png");
  await writePng(unsupported, 16);
  await writeFile(empty, Buffer.alloc(0));
  await writeFile(absurd, Buffer.alloc(0));
  // Sparse file: costs nothing to create, still trips the decode ceiling.
  await truncate(absurd, MAX_COMPRESSIBLE_BACKGROUND_IMAGE_BYTES + 1);

  await expect(store.inspect(unsupported)).rejects.toThrow("PNG, JPEG, WebP, or GIF");
  await expect(store.inspect(empty)).rejects.toThrow("empty");
  await expect(store.inspect(absurd)).rejects.toThrow("too large to compress");
  await expect(store.inspect(join(root, "missing.png"))).rejects.toThrow("can no longer be read");
});

test("stores an encoded copy under its own extension and prunes the previous one", async () => {
  const { store, dir } = await makeStore();
  const source = join(await mkdtemp(join(tmpdir(), "pi-gui-background-source-")), "wallpaper.png");
  await writePng(source, 2_048);

  const first = await store.saveBytes({
    name: "wallpaper.webp",
    mimeType: "image/webp",
    data: Buffer.alloc(4_096, 1),
  });
  expect(first.mimeType).toBe("image/webp");
  expect(first.sizeBytes).toBe(4_096);
  expect(first.storedName).toMatch(/^[0-9a-f-]{36}\.webp$/);
  expect((await stat(join(dir, first.storedName))).size).toBe(4_096);

  // A picked file can still be copied verbatim alongside it.
  const picked = await store.save(source);
  expect(picked.mimeType).toBe("image/png");
  expect(await readdir(dir)).toEqual([picked.storedName]);

  // And replacing that copy drops the file it superseded.
  const second = await store.saveBytes({
    name: "other.webp",
    mimeType: "image/webp",
    data: Buffer.alloc(1_024, 2),
  });
  expect(await readdir(dir)).toEqual([second.storedName]);
});

test("refuses an empty or oversized encoded copy", async () => {
  const { store } = await makeStore();

  await expect(
    store.saveBytes({ name: "empty.webp", mimeType: "image/webp", data: Buffer.alloc(0) }),
  ).rejects.toThrow("empty");
  await expect(
    store.saveBytes({
      name: "huge.webp",
      mimeType: "image/webp",
      data: Buffer.alloc(MAX_BACKGROUND_IMAGE_BYTES + 1, 3),
    }),
  ).rejects.toThrow("smaller than 10 MB");
  await expect(
    store.saveBytes({ name: "odd.png", mimeType: "application/pdf", data: Buffer.alloc(16, 4) }),
  ).rejects.toThrow("PNG, JPEG, WebP, or GIF");
});
