import { expect, test } from "@playwright/test";
import {
  buildPreviewDocument,
  isWorkspaceImagePath,
  parseWorkspaceImagePath,
} from "../../src/features/conversation/markdown-media";
import { extractMessageReferences } from "../../src/features/conversation/markdown-references";

const WORKSPACE = "D:/Projects/Demo App";

test("workspace image paths stay inside the workspace and allow only image files", () => {
  expect(parseWorkspaceImagePath("assets/ui.png", WORKSPACE)).toBe("assets/ui.png");
  expect(parseWorkspaceImagePath("./assets/UI%20Mock.SVG", WORKSPACE)).toBe("assets/UI Mock.SVG");
  expect(parseWorkspaceImagePath("D:/Projects/Demo App/shots/ui.webp", WORKSPACE)).toBe(
    "shots/ui.webp",
  );
  for (const raw of [
    "src/app.ts",
    "../secret.png",
    "D:/Projects/Other/ui.png",
    "https://example.com/ui.png",
    "data:image/png;base64,AAAA",
    "pi-gui-image://image/a/b/c/0",
    "assets/ui.png?cache=1",
  ]) {
    expect(parseWorkspaceImagePath(raw, WORKSPACE)).toBeNull();
  }
  expect(isWorkspaceImagePath("assets/picture.jpeg")).toBe(true);
  expect(isWorkspaceImagePath("assets/readme.md")).toBe(false);
});

test("preview documents inject CSP and the link bridge before user scripts", () => {
  const html = buildPreviewDocument(
    "html",
    '<!doctype html><html><head><script>window.user = 1;</script></head><body><a href="src/app.ts">open</a></body></html>',
  );
  expect(html).toContain("Content-Security-Policy");
  expect(html).toContain("default-src 'none'");
  expect(html).toContain("connect-src 'none'");
  expect(html).toContain("script-src 'unsafe-inline'");
  expect(html).toContain("img-src data: blob:");
  expect(html).toContain("pi-gui-preview-link");
  expect(html.indexOf("Content-Security-Policy")).toBeLessThan(html.indexOf("window.user"));
  expect(html.indexOf("pi-gui-preview-link")).toBeLessThan(html.indexOf("window.user"));

  const fragment = buildPreviewDocument("html", "<button>Go</button>");
  expect(fragment).toContain("<!doctype html>");
  expect(fragment).toContain("<body><button>Go</button></body>");

  const svg = buildPreviewDocument(
    "svg",
    '<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg"><rect/></svg>',
  );
  expect(svg).toContain("Content-Security-Policy");
  expect(svg).toContain("<svg");
  expect(svg).not.toContain("<?xml");
});

test("reference extraction finds files, images and links and skips code fences", () => {
  const markdown = [
    'Generated mockup: ![Generated UI](assets/ui.png "UI")',
    "See [source](src/app.ts:2), [docs](https://example.com/docs), and `notes/readme.md#L4`.",
    "Also assets/ui.png and https://example.com/docs.",
    "```ts",
    "const hidden = 'src/hidden.ts:1';",
    "```",
    "Missing [remote image](https://example.com/remote.png).",
  ].join("\n");
  const references = extractMessageReferences(markdown, WORKSPACE);
  expect(references).toEqual([
    { kind: "image", path: "assets/ui.png", label: "Generated UI" },
    { kind: "file", path: "src/app.ts", label: "source", line: 2, endLine: 2 },
    { kind: "link", url: "https://example.com/docs", label: "docs" },
    {
      kind: "file",
      path: "notes/readme.md",
      label: "notes/readme.md#L4",
      line: 4,
      endLine: 4,
    },
    { kind: "link", url: "https://example.com/remote.png", label: "remote image" },
  ]);
  expect(
    references.some((reference) => "path" in reference && reference.path.includes("hidden")),
  ).toBe(false);
});
