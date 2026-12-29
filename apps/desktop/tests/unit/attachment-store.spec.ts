import { expect, test } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AttachmentStore } from "../../electron/persistence/attachment-store";

const imageAttachment = {
  id: "image-1",
  kind: "image" as const,
  name: "diagram.png",
  mimeType: "image/png",
  data: "AA==",
};

const longCyrillicKey = `D:\\Projects\\${"Очень длинное имя проекта ".repeat(4)}:${randomUUID()}`;
const hugeKey = `D:\\${"nested-project/".repeat(120)}:session`;

test("bounds a long encoded session key and keeps the stored attachments readable", async () => {
  const dir = await mkdtemp(join(tmpdir(), "pi-attachment-store-"));
  try {
    const store = new AttachmentStore(dir);
    await store.write(longCyrillicKey, [imageAttachment]);

    const names = await readdir(join(dir, "attachments"));
    expect(names).toHaveLength(1);
    expect(Buffer.byteLength(names[0]!)).toBeLessThanOrEqual(180);

    await expect(store.read(longCyrillicKey)).resolves.toEqual([imageAttachment]);
    await expect(store.listKeys()).resolves.toEqual([longCyrillicKey]);

    await store.remove(longCyrillicKey);
    await expect(store.listKeys()).resolves.toEqual([]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("falls back to a hashed file that records the session key", async () => {
  const dir = await mkdtemp(join(tmpdir(), "pi-attachment-store-"));
  try {
    const store = new AttachmentStore(dir);
    await store.write(hugeKey, [imageAttachment]);

    const names = await readdir(join(dir, "attachments"));
    expect(names).toHaveLength(1);
    expect(names[0]).toMatch(/^@sha256-[a-f0-9]{64}\.json$/);
    expect(Buffer.byteLength(names[0]!)).toBeLessThanOrEqual(180);

    const stored = JSON.parse(await readFile(join(dir, "attachments", names[0]!), "utf8")) as {
      sessionKey?: string;
    };
    expect(stored.sessionKey).toBe(hugeKey);

    await expect(store.read(hugeKey)).resolves.toEqual([imageAttachment]);
    await expect(store.listKeys()).resolves.toEqual([hugeKey]);

    await store.remove(hugeKey);
    await expect(store.listKeys()).resolves.toEqual([]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("keeps the existing percent-encoded filename for short keys", async () => {
  const dir = await mkdtemp(join(tmpdir(), "pi-attachment-store-"));
  const key = "C:\\workspace:session";
  try {
    const store = new AttachmentStore(dir);
    await store.write(key, [imageAttachment]);

    await expect(readdir(join(dir, "attachments"))).resolves.toEqual([
      `${encodeURIComponent(key)}.json`,
    ]);
    await expect(store.read(key)).resolves.toEqual([imageAttachment]);
    await expect(store.listKeys()).resolves.toEqual([key]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
