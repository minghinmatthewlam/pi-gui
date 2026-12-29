import { mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { expect, test, type Locator } from "@playwright/test";
import {
  type DesktopHarness,
  launchDesktop,
  makeUserDataDir,
  makeWorkspace,
  seedAgentDir,
  seedNamedTextSessionFixture,
  selectSession,
  selectSidePanel,
} from "../helpers/electron-app";

const SESSION_TITLE = "File line fixture session";

test("installed Pi Markdown documentation opens using its actual project path", async () => {
  const userDataDir = await makeUserDataDir();
  const agentDir = join(userDataDir, "agent");
  const workspacePath = resolve(__dirname, "../../../..");
  const docs = "node_modules/@earendil-works/pi-coding-agent/docs";
  await seedAgentDir(agentDir);
  await seedNamedTextSessionFixture(agentDir, workspacePath, {
    title: "Installed documentation links",
    userText: "Open the actual Pi documentation",
    assistantText: `[Configuration](${docs}/configuration.md) [Security](${docs}/security.md)`,
  });
  const harness = await launchDesktop(userDataDir, {
    agentDir,
    initialWorkspaces: [workspacePath],
    testMode: "foreground",
  });
  try {
    const window = await harness.firstWindow();
    await selectSession(window, "Installed documentation links");
    const assistant = window.locator(".timeline-item--assistant");
    for (const [label, marker] of [
      ["Configuration", "Pi supports user-level and project configuration"],
      ["Security", "Understand project trust"],
    ]) {
      await assistant.getByRole("button", { name: label, exact: true }).click();
      await expect(window.getByTestId("file-workbench-preview")).toContainText(marker);
    }
    await window.screenshot({ path: test.info().outputPath("installed-markdown-docs.png") });
  } finally {
    await harness.close();
  }
});

test("reported website and document references route correctly and missing targets explain the failure", async () => {
  const userDataDir = await makeUserDataDir();
  const agentDir = join(userDataDir, "agent");
  const workspacePath = await makeWorkspace("Reported chat links");
  await mkdir(join(workspacePath, "docs"), { recursive: true });
  await writeFile(join(workspacePath, "docs/configuration.md"), "configuration-link-marker\n");
  await writeFile(join(workspacePath, "security.md"), "security-link-marker\n");
  await writeFile(join(workspacePath, "main.jsx"), 'export const marker = "jsx-link-marker";\n');
  await seedAgentDir(agentDir);
  await seedNamedTextSessionFixture(agentDir, workspacePath, {
    title: "Reported links regression",
    userText: "Open references",
    assistantText:
      "Проверю через crates.io (read-only). Project trust: docs/configuration.md, security.md. Архитектура [main.jsx 1634 строк](main.jsx). [Missing document](docs/not-here.md).",
  });
  const harness = await launchDesktop(userDataDir, {
    agentDir,
    initialWorkspaces: [workspacePath],
    testMode: "foreground",
  });
  try {
    const window = await harness.firstWindow();
    await selectSession(window, "Reported links regression");
    const assistant = window.locator(".timeline-item--assistant");
    const opened = await captureOpenedExternalUrls(harness);
    const originalUrl = window.url();
    await assistant.getByRole("button", { name: "Missing document", exact: true }).click();
    await expect(window.getByTestId("action-feedback")).toContainText("docs/not-here.md");
    await window.getByRole("button", { name: "Dismiss notification" }).click();
    await assistant.getByRole("link", { name: "crates.io", exact: true }).click();
    await expect.poll(opened).toEqual(["https://crates.io/"]);
    expect(window.url()).toBe(originalUrl);
    for (const [label, marker] of [
      ["docs/configuration.md", "configuration-link-marker"],
      ["security.md", "security-link-marker"],
      ["main.jsx 1634 строк", "jsx-link-marker"],
    ]) {
      await assistant.getByRole("button", { name: label, exact: true }).click();
      await expect(window.getByTestId("file-workbench-preview")).toContainText(marker);
    }
    await window.screenshot({ path: test.info().outputPath("reported-chat-links.png") });
  } finally {
    await harness.close();
  }
});

test("Windows Markdown hyperlinks open files with spaces and Cyrillic names", async () => {
  const userDataDir = await makeUserDataDir();
  const agentDir = join(userDataDir, "agent");
  const workspacePath = await makeWorkspace("File links with spaces");
  await mkdir(join(workspacePath, "docs"), { recursive: true });
  await writeFile(
    join(workspacePath, "docs", "Мой файл.md"),
    "# Document\nspace-link-marker\n",
    "utf8",
  );
  await seedAgentDir(agentDir);
  const absolute = workspacePath.replaceAll("\\", "/") + "/docs/Мой файл.md";
  await seedNamedTextSessionFixture(agentDir, workspacePath, {
    title: "Windows link regression",
    userText: "Open the linked document",
    assistantText: `[Document with spaces](<${absolute}:2>) and [Encoded document](${encodeURI(absolute)})`,
  });
  const harness = await launchDesktop(userDataDir, {
    agentDir,
    initialWorkspaces: [workspacePath],
    testMode: "foreground",
  });
  try {
    const window = await harness.firstWindow();
    await selectSession(window, "Windows link regression");
    const assistant = window.locator(".timeline-item--assistant");
    await assistant.getByRole("button", { name: "Document with spaces", exact: true }).click();
    await expect(window.getByTestId("file-workbench-preview")).toContainText("space-link-marker");
    await expect(window.locator('[data-testid="file-line-mark"][data-line="2"]')).toContainText(
      "space-link-marker",
    );
    await assistant.getByRole("button", { name: "Encoded document", exact: true }).click();
    await expect(window.getByTestId("file-workbench-preview")).toContainText("space-link-marker");
    await expect(window.getByTestId("file-line-mark")).toHaveCount(0);
    await window.screenshot({ path: test.info().outputPath("windows-file-hyperlink.png") });
  } finally {
    await harness.close();
  }
});

function assistantMessage(workspacePath: string): string {
  return [
    "See src/app.ts:3 for the marker.",
    "Inline `src/app.ts:10-20` covers a range.",
    "[Implementation](src/app.ts#L3) uses a hash.",
    "Column [notes](notes.md:2:4).",
    `Absolute ${workspacePath.replaceAll("\\", "/")}/src/app.ts:3 is in this workspace.`,
    "Outside /etc/hosts:1 stays plain.",
    "Missing missing.ts:2 is absent.",
    "Ignored secret.txt:1 is gitignored.",
    "Long src/long.ts:350 sits far down.",
    "Tree nested/file-79.txt:1 is the last row.",
    "Web [Docs](https://example.com/docs) and [email fallback](mailto:test@example.com).",
    "",
    "```",
    "src/app.ts:3",
    "```",
    "",
  ].join("\n");
}

async function captureOpenedExternalUrls(
  harness: DesktopHarness,
): Promise<() => Promise<readonly string[]>> {
  await harness.electronApp.evaluate(({ shell }) => {
    const globals = globalThis as typeof globalThis & { __piGuiOpenedExternalUrls?: string[] };
    globals.__piGuiOpenedExternalUrls = [];
    shell.openExternal = async (url: string) => {
      globals.__piGuiOpenedExternalUrls?.push(url);
    };
  });
  return () =>
    harness.electronApp.evaluate(
      () =>
        (globalThis as typeof globalThis & { __piGuiOpenedExternalUrls?: string[] })
          .__piGuiOpenedExternalUrls ?? [],
    );
}

function fileButton(assistant: Locator, name: string): Locator {
  return assistant.getByRole("button", { name, exact: true });
}

async function expectBoxInside(inner: Locator, outer: Locator): Promise<void> {
  // Folder disclosure and pane opening now animate; require the final visible bounds.
  await expect
    .poll(async () => {
      const item = await inner.boundingBox();
      const container = await outer.boundingBox();
      return Boolean(
        item &&
        container &&
        item.y >= container.y - 2 &&
        item.y + item.height <= container.y + container.height + 2,
      );
    })
    .toBe(true);
}

test("assistant file lines open in the Files panel and web links stay external", async () => {
  test.setTimeout(120_000);
  const userDataDir = await makeUserDataDir();
  const agentDir = join(userDataDir, "agent");
  const workspacePath = await makeWorkspace("file-line-workspace");
  await mkdir(join(workspacePath, "src"), { recursive: true });
  await mkdir(join(workspacePath, "nested"), { recursive: true });
  const appLines = Array.from({ length: 25 }, (_, index) => {
    const line = index + 1;
    if (line === 3 || line === 10 || line === 20) {
      return `marker-${line}`;
    }
    return `app line ${line}`;
  });
  await writeFile(join(workspacePath, "src", "app.ts"), `${appLines.join("\n")}\n`, "utf8");
  const longLines = Array.from({ length: 400 }, (_, index) =>
    index + 1 === 350 ? "marker-350" : `long line ${index + 1}`,
  );
  await writeFile(join(workspacePath, "src", "long.ts"), `${longLines.join("\n")}\n`, "utf8");
  await writeFile(
    join(workspacePath, "notes.md"),
    "# Title\nLine two is here\nLine three\n",
    "utf8",
  );
  await writeFile(join(workspacePath, ".gitignore"), "secret.txt\n", "utf8");
  await writeFile(join(workspacePath, "secret.txt"), "ignored secret line\n", "utf8");
  await Promise.all(
    Array.from({ length: 80 }, (_, index) =>
      writeFile(
        join(workspacePath, "nested", `file-${String(index).padStart(2, "0")}.txt`),
        `nested ${index}\n`,
        "utf8",
      ),
    ),
  );
  await seedAgentDir(agentDir);
  await seedNamedTextSessionFixture(agentDir, workspacePath, {
    title: SESSION_TITLE,
    userText: "Please open src/app.ts:3",
    assistantText: assistantMessage(workspacePath),
  });

  const harness = await launchDesktop(userDataDir, {
    agentDir,
    initialWorkspaces: [workspacePath],
    testMode: "background",
  });

  try {
    const window = await harness.firstWindow();
    await selectSession(window, SESSION_TITLE);
    const appUrl = window.url();
    const openedExternalUrls = await captureOpenedExternalUrls(harness);
    const assistant = window.locator(".timeline-item--assistant");
    const user = window.locator(".timeline-item--user");

    await expect(user).toContainText("src/app.ts:3");
    await expect(user.getByTestId("workspace-file-link")).toHaveCount(0);
    await expect(assistant.locator("pre").getByTestId("workspace-file-link")).toHaveCount(0);
    await expect(assistant.locator("pre")).toContainText("src/app.ts:3");
    await expect(fileButton(assistant, "/etc/hosts:1")).toHaveCount(0);
    await expect(assistant).toContainText("/etc/hosts:1");

    await assistant.getByRole("link", { name: "Docs" }).click();
    await expect.poll(openedExternalUrls).toEqual(["https://example.com/docs"]);
    expect(window.url()).toBe(appUrl);
    await expect(window.getByTestId("file-workbench")).toHaveCount(0);

    await selectSidePanel(window, "Review");
    await expect(window.locator(".diff-panel")).toBeVisible();
    await fileButton(assistant, "missing.ts:2").click();
    await expect(window.locator(".diff-panel")).toBeVisible();
    await expect(window.getByTestId("file-workbench")).toHaveCount(0);

    await fileButton(assistant, "src/app.ts:3").click();
    await expect(window.getByTestId("file-workbench")).toBeVisible();
    await expect(window.locator(".diff-panel")).toHaveCount(0);
    const appRow = window.locator('.file-workbench__tree-row--file[data-file-path="src/app.ts"]');
    await expect(appRow).toBeVisible();
    await expect(appRow).toHaveClass(/file-workbench__tree-row--selected/);
    const lineThree = window.locator('[data-testid="file-line-mark"][data-line="3"]');
    await expect(lineThree).toHaveCount(1);
    await expect(lineThree).toContainText("marker-3");

    await appRow.click();
    await expect(window.getByTestId("file-line-mark")).toHaveCount(0);
    await expect(window.getByTestId("file-workbench-preview")).toContainText("marker-3");

    await fileButton(assistant, "src/app.ts:10-20").click();
    const range = window.getByTestId("file-line-mark");
    await expect(range).toHaveCount(11);
    await expect(range.first()).toHaveAttribute("data-line", "10");
    await expect(range.last()).toHaveAttribute("data-line", "20");
    await expect(range.first()).toContainText("marker-10");
    await expect(range.last()).toContainText("marker-20");

    await fileButton(assistant, "Implementation").click();
    await expect(window.locator('[data-testid="file-line-mark"][data-line="3"]')).toContainText(
      "marker-3",
    );
    await fileButton(assistant, `${workspacePath.replaceAll("\\", "/")}/src/app.ts:3`).click();
    await expect(window.locator('[data-testid="file-line-mark"][data-line="3"]')).toBeVisible();

    await fileButton(assistant, "notes").click();
    await expect(window.locator(".file-editor__source")).toBeVisible();
    await expect(window.locator('[data-testid="file-line-mark"][data-line="2"]')).toContainText(
      "Line two is here",
    );
    await window
      .getByTestId("file-editor")
      .getByTestId("file-workbench-tab")
      .filter({ hasText: "notes.md" })
      .locator(".file-editor__tab-button")
      .click();
    await expect(window.locator(".file-editor__markdown")).toBeVisible();
    await expect(window.locator(".file-editor__source")).toHaveCount(0);
    await fileButton(assistant, "notes").click();
    await expect(window.locator(".file-editor__source")).toBeVisible();
    await expect(window.locator('[data-testid="file-line-mark"][data-line="2"]')).toBeVisible();

    await fileButton(assistant, "src/long.ts:350").click();
    const longMark = window.locator('[data-testid="file-line-mark"][data-line="350"]');
    await expect(longMark).toContainText("marker-350");
    await expectBoxInside(longMark, window.locator(".file-editor__body"));

    await fileButton(assistant, "nested/file-79.txt:1").click();
    const lastRow = window.locator(
      '.file-workbench__tree-row--file[data-file-path="nested/file-79.txt"]',
    );
    await expect(lastRow).toBeVisible();
    await expectBoxInside(lastRow, window.locator(".file-workbench__tree"));

    await fileButton(assistant, "secret.txt:1").click();
    await expect(window.getByTestId("file-workbench-preview")).toContainText("ignored secret line");
    await expect(
      window.locator('.file-workbench__tree-row--file[data-file-path="secret.txt"]'),
    ).toHaveCount(0);
    await expect(window.getByTestId("file-line-mark")).toContainText("ignored secret line");
  } finally {
    await harness.close();
  }
});
