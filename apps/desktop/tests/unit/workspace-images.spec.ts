import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { readWorkspaceImage } from "../../electron/platform/files/workspace-images";
import { TINY_PNG_BASE64 } from "../helpers/electron-app";

async function withWorkspace(run: (workspacePath: string) => Promise<void>): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), "pi-gui-workspace-images-"));
  try {
    await run(root);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

test("reads workspace raster and SVG images as data URLs", async () => {
  await withWorkspace(async (workspacePath) => {
    await writeFile(join(workspacePath, "ui.png"), Buffer.from(TINY_PNG_BASE64, "base64"));
    await writeFile(
      join(workspacePath, "mock.svg"),
      '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="10" height="10"/></svg>',
      "utf8",
    );

    const png = await readWorkspaceImage(workspacePath, "ui.png");
    expect(png.mimeType).toBe("image/png");
    expect(png.path).toBe("ui.png");
    expect(png.dataUrl).toBe(`data:image/png;base64,${TINY_PNG_BASE64}`);
    expect(png.sizeBytes).toBe(Buffer.from(TINY_PNG_BASE64, "base64").length);

    const svg = await readWorkspaceImage(workspacePath, "mock.svg");
    expect(svg.mimeType).toBe("image/svg+xml");
    expect(svg.dataUrl.startsWith("data:image/svg+xml;base64,")).toBe(true);
    expect(Buffer.from(svg.dataUrl.split(",")[1]!, "base64").toString("utf8")).toContain("<svg");
  });
});

test("rejects non-images, disguised files and paths outside the workspace", async () => {
  await withWorkspace(async (workspacePath) => {
    await writeFile(join(workspacePath, "notes.txt"), "text", "utf8");
    await writeFile(join(workspacePath, "fake.png"), "not a png", "utf8");
    await writeFile(join(workspacePath, "html.svg"), "<html>not svg</html>", "utf8");
    await writeFile(join(workspacePath, "outside.png"), "ignore", "utf8");

    await expect(readWorkspaceImage(workspacePath, "notes.txt")).rejects.toThrow(/Unsupported/);
    await expect(readWorkspaceImage(workspacePath, "fake.png")).rejects.toThrow(/valid image/);
    await expect(readWorkspaceImage(workspacePath, "html.svg")).rejects.toThrow(/valid image/);
    await expect(readWorkspaceImage(workspacePath, "../outside.png")).rejects.toThrow(
      /escapes workspace/,
    );
    await expect(readWorkspaceImage(workspacePath, "missing.png")).rejects.toThrow();
  });
});
