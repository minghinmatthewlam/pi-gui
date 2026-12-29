import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { decodePng } from "../check-visuals.mjs";
import { renderContactSheet } from "../contact-sheet.mjs";
import { encodePng } from "../generate-sprites.mjs";

function solidPng(width, height, [r, g, b]) {
  const rgba = Buffer.alloc(width * height * 4);
  for (let i = 0; i < width * height; i += 1) {
    rgba[i * 4] = r;
    rgba[i * 4 + 1] = g;
    rgba[i * 4 + 2] = b;
    rgba[i * 4 + 3] = 255;
  }
  return encodePng(width, height, rgba);
}

test("contact sheet combines previews into a grid of resized cells", () => {
  const root = mkdtempSync(join(tmpdir(), "pigui-sheet-"));
  try {
    writeFileSync(join(root, "a.png"), solidPng(8, 8, [200, 30, 30]));
    writeFileSync(join(root, "b.png"), solidPng(8, 8, [30, 30, 200]));
    const out = join(root, "nested", "sheet.png");
    const result = renderContactSheet({
      dir: root,
      names: ["a.png", "b.png"],
      out,
      columns: 2,
      cellWidth: 16,
    });
    assert.equal(result.width, 32);
    assert.equal(result.height, 16);
    const decoded = decodePng(readFileSync(out));
    const pixel = (x, y) => [
      ...decoded.pixels.subarray((y * decoded.width + x) * 4, (y * decoded.width + x) * 4 + 3),
    ];
    assert.deepEqual(pixel(4, 4), [200, 30, 30]);
    assert.deepEqual(pixel(20, 4), [30, 30, 200]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("contact sheet rejects missing inputs", () => {
  const root = mkdtempSync(join(tmpdir(), "pigui-sheet-missing-"));
  try {
    assert.throws(
      () => renderContactSheet({ dir: root, names: ["missing.png"], out: join(root, "out.png") }),
      /missing/,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
