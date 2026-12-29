import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { ProjectStore } from "../../electron/projects/project-store";

test("project store creates, persists, reloads and matches folders", async () => {
  const userData = await mkdtemp(join(tmpdir(), "pi-project-store-"));
  const store = new ProjectStore(userData);
  await store.ensureLoaded();
  expect(store.all().length).toBe(0);

  const created = await store.create("Aura", ["D:\\Proj\\Aura", "D:\\Docs"]);
  expect(created.name).toBe("Aura");
  expect(created.folderPaths).toEqual(["D:\\Proj\\Aura", "D:\\Docs"]);

  // A second store instance over the same userData sees the persisted project.
  const reloaded = new ProjectStore(userData);
  await reloaded.ensureLoaded();
  expect(reloaded.all().length).toBe(1);
  expect(reloaded.byId(created.id)?.name).toBe("Aura");

  // Folder matching is case- and separator-insensitive.
  expect(reloaded.findByFolderPath("d:/proj/aura/")?.id).toBe(created.id);
  expect(reloaded.findByFolderPath("D:/Other")).toBeUndefined();

  // Rename and folder edits persist and land in byId.
  await reloaded.rename(created.id, "AuraCode");
  await reloaded.setFolders(created.id, ["D:\\Proj\\Aura"]);
  expect(reloaded.byId(created.id)?.name).toBe("AuraCode");
  expect(reloaded.byId(created.id)?.folderPaths).toEqual(["D:\\Proj\\Aura"]);

  // A blank name falls back to the folder basename.
  const unnamed = await reloaded.create("  ", ["D:\\Proj\\Zeta"]);
  expect(unnamed.name).toBe("Zeta");

  // Remove is final and persisted.
  await reloaded.remove(created.id);
  expect(reloaded.byId(created.id)).toBeUndefined();
  const again = new ProjectStore(userData);
  await again.ensureLoaded();
  expect(again.all().map((project) => project.name)).toEqual(["Zeta"]);

  // The file itself is valid JSON with a projects array.
  const raw = JSON.parse(await readFile(join(userData, "projects.json"), "utf8")) as {
    projects: unknown[];
  };
  expect(Array.isArray(raw.projects)).toBe(true);
});

test("project pin/unpin persists without changing folder ownership order", async () => {
  const dir = await mkdtemp(join(tmpdir(), "pi-project-pins-"));
  const store = new ProjectStore(dir);
  await store.ensureLoaded();
  const first = await store.create("First", ["D:/Shared"]);
  const second = await store.create("Second", ["D:/Shared"]);
  await store.setPinned(second.id, true);
  const reopened = new ProjectStore(dir);
  await reopened.ensureLoaded();
  expect(reopened.byId(second.id)?.pinnedAt).toBeTruthy();
  expect(reopened.findByFolderPath("d:/shared")?.id).toBe(first.id);
  await reopened.setPinned(second.id, false);
  const again = new ProjectStore(dir);
  await again.ensureLoaded();
  expect(again.byId(second.id)?.pinnedAt).toBeUndefined();
});
