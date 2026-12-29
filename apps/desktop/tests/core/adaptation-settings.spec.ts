import { readFile, writeFile, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import {
  getDesktopState,
  launchDesktop,
  makeUserDataDir,
  makeWorkspace,
} from "../helpers/electron-app";

const note = (id: string, text: string, tags: string[]) => ({
  id,
  text,
  tags,
  checkedAt: "2026-12-13T10:00:00.000Z",
  source: { kind: "tool", id: "call-1", toolName: "bash", excerpt: text },
});

/**
 * Settings → Adaptation is the user's view of the deterministic lessons: what was learned in
 * this project, a switch to stop learning, and "Forget" for a single fact. The facts themselves
 * are project notes, so the test seeds the real file instead of faking the IPC layer.
 */
test("adaptation settings list learned lessons, toggle learning and forget one", async () => {
  const profile = await makeUserDataDir();
  const workspace = await makeWorkspace("adaptation");
  await mkdir(join(workspace, ".pi"), { recursive: true });
  const notesPath = join(workspace, ".pi", "project-notes.json");
  await writeFile(
    notesPath,
    JSON.stringify({
      version: 1,
      notes: [
        note("build-check", "Build with pnpm --filter @pi-gui/desktop typecheck", ["build"]),
        {
          ...note("lesson-cmd", '"npm run build" failed; "cmd /c npm run build" worked', [
            "lesson",
            "bash",
          ]),
          usage: { applied: 2, helped: 1, lastAppliedAt: "2026-12-13T11:00:00.000Z" },
        },
        {
          ...note(
            "recipe-build",
            'For "Собери проект" these checks worked: project_verify build; project_verify files',
            ["recipe", "verification"],
          ),
          source: {
            kind: "tool",
            id: "call-2",
            toolName: "project_verify",
            excerpt: "project_verify build; project_verify files",
            intentKey: "recipe:pv:build,pv:files",
            workingCommands: ["project_verify build", "project_verify files"],
            fingerprintKind: "none",
          },
          usage: { applied: 3, helped: 2, lastAppliedAt: "2026-12-13T12:00:00.000Z" },
        },
      ],
    }),
  );

  let app = await launchDesktop(profile, {
    initialWorkspaces: [workspace],
    testMode: "background",
  });
  try {
    let window = await app.firstWindow();
    await window.keyboard.press("Control+,");
    await expect(window.getByTestId("settings-surface")).toBeVisible();
    await window.getByRole("button", { name: "Adaptation", exact: true }).click();

    const notes = window.getByTestId("adaptation-notes");
    await expect(notes).toBeVisible();
    await expect(notes.locator(".adaptation-note")).toHaveCount(1);
    await expect(notes).toContainText("cmd /c npm run build");
    await expect(notes).toContainText("applied 2 · helped 1");
    // A hand-written note is not a lesson and stays out of this page.
    await expect(notes).not.toContainText("typecheck");

    const recipes = window.getByTestId("adaptation-recipes");
    await expect(recipes).toBeVisible();
    await expect(recipes.locator(".adaptation-note")).toHaveCount(1);
    await expect(recipes).toContainText("project_verify build");
    await expect(recipes).toContainText("applied 3 · helped 2");
    await expect(window.getByTestId("adaptation-lessons-stats")).toContainText(
      "1 total · applied 2 · helped 1",
    );
    await expect(window.getByTestId("adaptation-recipes-stats")).toContainText(
      "1 total · applied 3 · helped 2",
    );

    const toggle = window.getByRole("switch", { name: "Learn from repeated mistakes" });
    await expect(toggle).toBeChecked();
    await toggle.click();
    await expect.poll(async () => (await getDesktopState(window)).adaptationEnabled).toBe(false);

    const noEgress = window.getByRole("switch", { name: "No egress" });
    await expect(noEgress).not.toBeChecked();
    await noEgress.click();
    await expect.poll(async () => (await getDesktopState(window)).noEgressEnabled).toBe(true);
    await expect(window.getByText(/Adaptation follows the model capabilities/)).toBeVisible();

    await recipes.getByRole("button", { name: "Forget" }).click();
    await expect(recipes).toBeHidden();
    const afterRecipeForget = JSON.parse(await readFile(notesPath, "utf8")) as {
      notes: { id: string }[];
    };
    expect(afterRecipeForget.notes.map((entry) => entry.id).sort()).toEqual([
      "build-check",
      "lesson-cmd",
    ]);

    await notes.getByRole("button", { name: "Forget" }).click();
    await expect(notes).toBeHidden();
    const saved = JSON.parse(await readFile(notesPath, "utf8")) as {
      notes: { id: string; tags: string[] }[];
    };
    expect(saved.notes.map((entry) => entry.id)).toEqual(["build-check"]);

    await app.close();
    app = await launchDesktop(profile, { initialWorkspaces: [workspace], testMode: "background" });
    window = await app.firstWindow();
    await window.keyboard.press("Control+,");
    await expect(window.getByTestId("settings-surface")).toBeVisible();
    await window.getByRole("button", { name: "Adaptation", exact: true }).click();
    // The switch is persisted, so a restart cannot silently turn learning back on.
    await expect(
      window.getByRole("switch", { name: "Learn from repeated mistakes" }),
    ).not.toBeChecked();
  } finally {
    await app.close();
  }
});
