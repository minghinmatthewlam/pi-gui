import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import {
  desktopShortcut,
  launchDesktop,
  makeUserDataDir,
  makeWorkspace,
  seedAgentDir,
} from "../helpers/electron-app";

test("settings shows read-only lifecycle counts and the log path", async () => {
  const profile = await makeUserDataDir();
  const agentDir = join(profile, "agent");
  const workspace = await makeWorkspace("agent-diagnostics");
  await seedAgentDir(agentDir, { withOpenAiAuth: false, withDefaultModel: false });
  await mkdir(join(profile, "audit"), { recursive: true });
  await writeFile(
    join(profile, "audit", "lifecycle.jsonl"),
    [
      { ts: "2026-01-01T00:00:00.000Z", event: "approval", decision: "granted" },
      { ts: "2026-01-01T00:00:01.000Z", event: "approval", decision: "denied" },
      { ts: "2026-01-01T00:00:02.000Z", event: "context_compaction_result" },
      { ts: "2026-01-01T00:00:03.000Z", event: "shell-exec", risk: "high" },
    ]
      .map((event) => JSON.stringify(event))
      .join("\n"),
  );
  const harness = await launchDesktop(profile, {
    agentDir,
    initialWorkspaces: [workspace],
    scrubProviderEnv: true,
    envOverrides: { PI_GUI_LOCAL_ONLY: "1" },
    testMode: "background",
  });
  try {
    const window = await harness.firstWindow();
    await window.keyboard.press(desktopShortcut(","));
    await expect(window.getByTestId("settings-surface")).toBeVisible();
    const surface = window.getByTestId("settings-surface");
    await surface.getByRole("button", { name: "Diagnostics", exact: true }).click();
    await expect(surface).toContainText("Agent diagnostics");
    await expect(surface).toContainText(
      "Approvals: 2 · Denials: 1 · Compactions: 1 · Context overflows: 0 · Context saved: 0 B",
    );
    await expect(surface).toContainText("Lifecycle log");
    await expect(surface).toContainText("lifecycle.jsonl");
    await expect(window.getByTestId("open-diagnostics-folder")).toBeEnabled();
  } finally {
    await harness.close();
  }
});

test("settings shows context bytes saved from projection events", async () => {
  const profile = await makeUserDataDir();
  const agentDir = join(profile, "agent");
  const workspace = await makeWorkspace("agent-diagnostics-saved");
  await seedAgentDir(agentDir, { withOpenAiAuth: false, withDefaultModel: false });
  await mkdir(join(profile, "audit"), { recursive: true });
  await writeFile(
    join(profile, "audit", "lifecycle.jsonl"),
    [
      {
        ts: "2026-01-01T00:00:00.000Z",
        event: "context_projection",
        measurement: "json_utf8_bytes",
        savedBytes: 2048,
      },
      {
        ts: "2026-01-01T00:00:01.000Z",
        event: "context_projection",
        measurement: "json_utf8_bytes",
        savedBytes: 512,
      },
    ]
      .map((event) => JSON.stringify(event))
      .join("\n"),
  );
  const harness = await launchDesktop(profile, {
    agentDir,
    initialWorkspaces: [workspace],
    scrubProviderEnv: true,
    envOverrides: { PI_GUI_LOCAL_ONLY: "1" },
    testMode: "background",
  });
  try {
    const window = await harness.firstWindow();
    await window.keyboard.press(desktopShortcut(","));
    await expect(window.getByTestId("settings-surface")).toBeVisible();
    const surface = window.getByTestId("settings-surface");
    await surface.getByRole("button", { name: "Diagnostics", exact: true }).click();
    await expect(surface).toContainText("Agent diagnostics");
    await expect(surface).toContainText("Context saved: 2.5 KB");
  } finally {
    await harness.close();
  }
});
