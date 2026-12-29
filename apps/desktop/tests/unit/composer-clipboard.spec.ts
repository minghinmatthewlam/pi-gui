import { expect, test } from "@playwright/test";
import { extractImageFilesFromClipboardData } from "../../src/features/conversation/composer-attachments";

test("clipboard item and file-list representations produce one image even with different metadata", () => {
  const item = new File(["pixels"], "image.png", { type: "image/png", lastModified: 1 });
  const listed = new File(["pixels"], "clipboard.png", { type: "image/png", lastModified: 2 });
  const transfer = {
    items: [{ kind: "file", getAsFile: () => item }],
    files: [listed],
  } as unknown as DataTransfer;
  expect(extractImageFilesFromClipboardData(transfer)).toEqual([item]);
});

test("clipboard preserves multiple image items and falls back to files when items are empty", () => {
  const first = new File(["a"], "one.png", { type: "image/png" });
  const second = new File(["b"], "two.png", { type: "image/png" });
  const transfer = {
    items: [first, second].map((file) => ({ kind: "file", getAsFile: () => file })),
    files: [first, second],
  } as unknown as DataTransfer;
  expect(extractImageFilesFromClipboardData(transfer)).toEqual([first, second]);
  expect(
    extractImageFilesFromClipboardData({ files: [first], items: [] } as unknown as DataTransfer),
  ).toEqual([first]);
});
