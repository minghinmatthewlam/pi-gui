import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import {
  openSecondarySurface,
  createNamedThread,
  desktopShortcut,
  launchDesktop,
  makeUserDataDir,
  makeWorkspace,
} from "../helpers/electron-app";

test("shows skills and settings surfaces from runtime data", async () => {
  test.setTimeout(60_000);
  const userDataDir = await makeUserDataDir();
  const workspacePath = await makeWorkspace("skills-settings-workspace");
  await mkdir(join(workspacePath, ".agents", "skills", "demo-skill"), { recursive: true });
  await writeFile(
    join(workspacePath, ".agents", "skills", "demo-skill", "SKILL.md"),
    `# Demo Skill

Use this skill when the user wants a short demo workflow.

## Workflow

1. Inspect the repo.
2. Summarize what changed.
`,
    "utf8",
  );

  const harness = await launchDesktop(userDataDir, {
    initialWorkspaces: [workspacePath],
    testMode: "background",
  });

  try {
    const window = await harness.firstWindow();
    await createNamedThread(window, "Skill test session");

    await openSecondarySurface(window, "Skills");
    await expect(window.getByTestId("skills-surface")).toBeVisible();
    await expect(window.getByTestId("skills-list")).toContainText("Demo Skill");
    await window.locator('[data-skill-name="demo-skill"] .resource-row__main').click();
    await expect(window.locator(".skill-detail")).toContainText("/skill:demo-skill");

    await window.getByRole("button", { name: "Try", exact: true }).click();
    await expect(window.getByTestId("skills-surface")).toHaveCount(0);
    await expect(window.getByTestId("composer")).toHaveValue("/skill:demo-skill ");

    await window.getByRole("button", { name: "Settings", exact: true }).click();
    await expect(window.locator(".settings-view")).toBeVisible();
    await expect(window.getByText("Notifications", { exact: true })).toBeVisible();
    await expect(window.locator(".settings-view")).toContainText("Skill slash commands");
    const skillCommandsToggle = window.getByRole("switch", {
      name: "Enable skill slash commands",
    });
    await expect(skillCommandsToggle).toBeChecked();
    await skillCommandsToggle.click();

    await window.getByRole("button", { name: "Back to app", exact: true }).click();
    const composer = window.getByTestId("composer");
    await composer.fill("/skill");
    // Host Actions still offers the built-in "Save as skill" action; only skill commands disappear.
    await expect(window.getByTestId("slash-menu")).not.toContainText("Demo Skill");

    await window.getByRole("button", { name: "Settings", exact: true }).click();
    await expect(skillCommandsToggle).not.toBeChecked();
    await skillCommandsToggle.click();
    await window.getByRole("button", { name: "Back to app", exact: true }).click();
    await composer.fill("/skill");
    const slashMenu = window.getByTestId("slash-menu");
    await expect(slashMenu).toContainText("Runtime Commands");
    await expect(slashMenu).toContainText("Demo Skill");
  } finally {
    await harness.close();
  }
});

test("skills and extensions live inside settings as one tabbed page", async () => {
  test.setTimeout(60_000);
  const userDataDir = await makeUserDataDir();
  const workspacePath = await makeWorkspace("skills-in-settings-workspace");
  await mkdir(join(workspacePath, ".agents", "skills", "demo-skill"), { recursive: true });
  await writeFile(
    join(workspacePath, ".agents", "skills", "demo-skill", "SKILL.md"),
    "# Demo Skill\n\nUse this skill when the user wants a short demo workflow.\n",
    "utf8",
  );
  const harness = await launchDesktop(userDataDir, {
    initialWorkspaces: [workspacePath],
    testMode: "background",
  });

  try {
    const window = await harness.firstWindow();
    await window.keyboard.press(desktopShortcut(","));
    await expect(window.getByTestId("settings-surface")).toBeVisible();
    await window.getByRole("button", { name: "Skills and extensions", exact: true }).click();

    const surface = window.getByTestId("skills-surface");
    await expect(surface).toBeVisible();
    await expect(surface.getByRole("tab", { name: /Skills/ })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    const list = window.getByTestId("skills-list");
    await expect(list.getByRole("heading", { name: /General/ })).toBeVisible();
    await expect(list.getByTestId("skills-token-summary")).toContainText(/In catalog: \d+/);
    await window.getByRole("button", { name: "Source", exact: true }).click();
    await expect(list.getByRole("heading", { name: /Workspace/ })).toBeVisible();
    await window.getByRole("button", { name: "Sets", exact: true }).click();

    const rowSwitch = list.getByRole("switch", { name: "Enable Demo Skill" });
    await expect(rowSwitch).toBeChecked();
    await rowSwitch.click();
    await expect(rowSwitch).not.toBeChecked();

    const row = list.locator('[data-skill-name="demo-skill"] .resource-row__main');
    await row.click();
    await expect(window.locator(".skill-detail")).toContainText("/skill:demo-skill");
    await expect(window.getByRole("button", { name: "All skills" })).toBeFocused();
    await expect(window.getByRole("switch", { name: "Enabled", exact: true })).not.toBeChecked();
    await window.keyboard.press("Escape");
    await expect(list).toBeVisible();
    await expect(surface).toBeVisible();
    await expect(row).toBeFocused();

    const search = surface.getByLabel("Search skills");
    await search.fill("demo");
    await surface.getByRole("tab", { name: /Skills/ }).focus();
    await window.keyboard.press("ArrowRight");
    const extensionsSurface = window.getByTestId("extensions-surface");
    await expect(extensionsSurface).toBeVisible();
    await expect(extensionsSurface.getByRole("tab", { name: /Extensions/ })).toBeFocused();
    await expect(extensionsSurface.getByLabel("Search extensions")).toHaveValue("");

    await window.getByRole("button", { name: "General", exact: true }).click();
    await expect(window.getByTestId("settings-surface")).toBeVisible();
    await expect(window.locator(".view-header__title")).toHaveText("General");
  } finally {
    await harness.close();
  }
});

test("matches skill slash commands by skill name aliases", async () => {
  test.setTimeout(60_000);
  const userDataDir = await makeUserDataDir();
  const workspacePath = await makeWorkspace("skills-alias-workspace");
  await mkdir(join(workspacePath, ".agents", "skills", "plan-loop"), { recursive: true });
  await writeFile(
    join(workspacePath, ".agents", "skills", "plan-loop", "SKILL.md"),
    `# Plan Loop

Use this skill for complex or high-risk implementation work that needs plan-first execution.
`,
    "utf8",
  );

  const harness = await launchDesktop(userDataDir, {
    initialWorkspaces: [workspacePath],
    testMode: "background",
  });

  try {
    const window = await harness.firstWindow();
    await createNamedThread(window, "Skill alias session");

    const composer = window.getByTestId("composer");
    const slashMenu = window.getByTestId("slash-menu");

    await composer.fill("/plan");
    await expect(slashMenu).toContainText("Plan Loop");
    await expect(slashMenu).toContainText("/skill:plan-loop");

    await composer.fill("/plan-loop");
    await expect(slashMenu).toContainText("Plan Loop");

    await composer.fill("/skill:plan-loop");
    await expect(slashMenu).toContainText("Plan Loop");
  } finally {
    await harness.close();
  }
});

test("skill sets drag: catalog, deferred tool search, off/manual only, overrides and persistence", async () => {
  test.setTimeout(120_000);
  const userDataDir = await makeUserDataDir();
  const workspacePath = await makeWorkspace("skills-sets-workspace");
  const skills: readonly [string, string][] = [
    ["unity-helper", "Build Unity scenes and editor scripts."],
    ["sprite-helper", "Generate 2D sprite sheets and animations."],
    ["plan-skill", "Draft implementation plans before coding."],
  ];
  for (const [name, description] of skills) {
    await mkdir(join(workspacePath, ".agents", "skills", name), { recursive: true });
    await writeFile(
      join(workspacePath, ".agents", "skills", name, "SKILL.md"),
      `---\nname: ${name}\ndescription: ${description}\n---\n\n# ${name}\n\nFollow these instructions.\n`,
      "utf8",
    );
  }

  let harness = await launchDesktop(userDataDir, {
    initialWorkspaces: [workspacePath],
    testMode: "background",
  });
  try {
    let window = await harness.firstWindow();
    await createNamedThread(window, "Skill sets session");
    await openSecondarySurface(window, "Skills");
    const initialCatalog = Number(
      /In catalog:\s*(\d+)/.exec(await window.getByTestId("skills-token-summary").innerText())?.[1],
    );
    expect(initialCatalog).toBeGreaterThanOrEqual(3);
    await expect(window.getByTestId("skills-token-summary")).toContainText(
      `In catalog: ${initialCatalog}`,
    );
    await expect(window.getByRole("heading", { name: /General/ })).toBeVisible();

    await window.getByRole("button", { name: "New set", exact: true }).click();
    await window.getByLabel("New set name").fill("Unity");
    await window.getByLabel("New set exposure").selectOption({ label: "Tool search" });
    await window.getByRole("button", { name: "Create set", exact: true }).click();
    const unitySection = window
      .locator(".skill-set")
      .filter({ has: window.getByRole("heading", { name: /^Unity/ }) });
    await expect(unitySection).toBeVisible();
    await expect(unitySection).toContainText("Drop skills here");

    // Drag the skill row into the set section.
    await window.locator('[data-skill-name="unity-helper"]').dragTo(unitySection);
    await expect(unitySection.locator('[data-skill-name="unity-helper"]')).toBeVisible();
    await expect(window.getByTestId("skill-exposure-unity-helper")).toHaveText("Tool search");
    await expect(window.getByTestId("skills-token-summary")).toContainText("Tool search: 1");

    // Accessible alternative: the row's set selector.
    await window.getByLabel("Set for Sprite Helper").selectOption({ label: "Unity" });
    await expect(unitySection.locator('[data-skill-name="sprite-helper"]')).toBeVisible();
    await expect(window.getByTestId("skills-token-summary")).toContainText("Tool search: 2");

    // A set's mode applies to its members.
    await window.getByLabel("Exposure for set Unity").selectOption({ label: "Catalog" });
    await expect(window.getByTestId("skill-exposure-unity-helper")).toHaveText("Catalog");
    await expect(window.getByTestId("skills-token-summary")).toContainText(
      `In catalog: ${initialCatalog}`,
    );

    // Per-skill override from the list badge, then reset from the detail page.
    await window.getByTestId("skill-exposure-unity-helper").click();
    await expect(window.getByTestId("skill-exposure-unity-helper")).toHaveText("Tool search *");
    await window.getByTestId("skill-exposure-unity-helper").click();
    await expect(window.getByTestId("skill-exposure-unity-helper")).toHaveText("Manual only *");
    await expect(window.getByTestId("skills-token-summary")).toContainText("Manual only: 1");
    await window.locator('[data-skill-name="unity-helper"] .resource-row__main').click();
    await expect(window.locator(".skill-detail")).toContainText(
      "Effective: no automatic model access",
    );
    await window.getByRole("button", { name: "Follow set default", exact: true }).click();
    await expect(window.locator(".skill-detail")).toContainText(
      "Effective: visible in every prompt",
    );
    await window.getByRole("button", { name: "All skills", exact: true }).click();
    await expect(window.getByTestId("skill-exposure-unity-helper")).toHaveText("Catalog");

    // Rename and switch the set to Tool search for restart persistence.
    await window.getByRole("button", { name: "Rename set Unity", exact: true }).click();
    await window.getByLabel("Set name for Unity").fill("Game Dev");
    await window.getByRole("button", { name: "Save set name", exact: true }).click();
    const gameDevSection = window
      .locator(".skill-set")
      .filter({ has: window.getByRole("heading", { name: /^Game Dev/ }) });
    await expect(gameDevSection).toBeVisible();
    await window.getByLabel("Exposure for set Game Dev").selectOption({ label: "Tool search" });
    await expect(window.getByTestId("skills-token-summary")).toContainText("Tool search: 2");
    await expect(window.getByTestId("skills-token-summary")).toContainText(
      `In catalog: ${initialCatalog - 2}`,
    );

    await harness.close();
    harness = await launchDesktop(userDataDir, {
      initialWorkspaces: [workspacePath],
      testMode: "background",
    });
    window = await harness.firstWindow();
    await openSecondarySurface(window, "Skills");
    const persistedSection = window
      .locator(".skill-set")
      .filter({ has: window.getByRole("heading", { name: /^Game Dev/ }) });
    await expect(persistedSection).toBeVisible();
    await expect(persistedSection.locator('[data-skill-name="unity-helper"]')).toBeVisible();
    await expect(persistedSection.locator('[data-skill-name="sprite-helper"]')).toBeVisible();
    await expect(window.getByTestId("skill-exposure-unity-helper")).toHaveText("Tool search");
    await expect(window.getByTestId("skills-token-summary")).toContainText("Tool search: 2");
    await expect(window.getByTestId("skills-token-summary")).toContainText(
      `In catalog: ${initialCatalog - 2}`,
    );

    // Deleting a custom set returns its skills to General.
    await window.getByRole("button", { name: "Delete set Game Dev", exact: true }).click();
    await window.getByRole("button", { name: "Confirm delete set Game Dev", exact: true }).click();
    await expect(
      window
        .locator(".skill-set")
        .filter({ has: window.getByRole("heading", { name: /Game Dev/ }) }),
    ).toHaveCount(0);
    await expect(window.getByRole("heading", { name: /General/ })).toBeVisible();
    await expect(window.getByTestId("skills-token-summary")).toContainText(
      `In catalog: ${initialCatalog}`,
    );
  } finally {
    await harness.close();
  }
});
