import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import {
  createNamedThread,
  launchDesktop,
  makeUserDataDir,
  makeWorkspace,
  selectSidePanel,
} from "../helpers/electron-app";

const DIFF = `diff --git a/a.ts b/a.ts
--- a/a.ts
+++ b/a.ts
@@ -1 +1 @@
-old
+new
`;

test("a GitHub PR is fetched with the token and its diff is sent for local review", async () => {
  test.setTimeout(120_000);
  let authorization: string | undefined;
  const server = createServer((request, response) => {
    authorization = request.headers.authorization;
    if (request.url !== "/repos/acme/widget/pulls/7") {
      response.writeHead(404).end();
      return;
    }
    if (String(request.headers.accept ?? "").includes("diff")) {
      response.writeHead(200, { "Content-Type": "text/plain" });
      response.end(DIFF);
      return;
    }
    response.writeHead(200, { "Content-Type": "application/json" });
    response.end(
      JSON.stringify({
        title: "Fix the widget",
        html_url: "https://github.com/acme/widget/pull/7",
        changed_files: 1,
      }),
    );
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  const userDataDir = await makeUserDataDir();
  const workspacePath = await makeWorkspace("pr-review");
  const harness = await launchDesktop(userDataDir, {
    initialWorkspaces: [workspacePath],
    testMode: "background",
    envOverrides: { GITHUB_TOKEN: "test-token", GITHUB_API_BASE_URL: baseUrl },
  });

  try {
    const window = await harness.firstWindow();
    await createNamedThread(window, "PR review session");
    await selectSidePanel(window, "Review");

    await window.getByTestId("review-pr-open").click();
    const dialog = window.getByTestId("pr-review");
    await expect(dialog).toBeVisible();
    await window.getByTestId("pr-review-input").fill("acme/widget#7");
    await window.getByTestId("pr-review-fetch").click();

    const composer = window.getByTestId("composer");
    await expect(composer).toHaveValue(/Fix the widget/);
    await expect(composer).toHaveValue(/widget-7\.diff/);
    await expect(dialog).toHaveCount(0);
    expect(authorization).toBe("Bearer test-token");
    const saved = await readFile(join(workspacePath, ".pi", "pr-review", "widget-7.diff"), "utf8");
    expect(saved).toContain("+new");
  } finally {
    await harness.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
