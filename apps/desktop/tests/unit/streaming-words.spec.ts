import { expect, test } from "@playwright/test";
import { rehypeStreamingWords } from "../../src/features/conversation/streaming-words";
import { remarkWorkspaceFileLines } from "../../src/features/conversation/workspace-file-line";

test("stream word animation leaves generated KaTeX and MathML subtrees untouched", () => {
  const tree = {
    type: "root",
    children: [
      {
        type: "element",
        tagName: "span",
        properties: { className: ["katex"] },
        children: [
          {
            type: "element",
            tagName: "math",
            children: [
              { type: "element", tagName: "mi", children: [{ type: "text", value: "x" }] },
            ],
          },
          { type: "element", tagName: "span", children: [{ type: "text", value: "x" }] },
        ],
      },
    ],
  };
  const before = structuredClone(tree);
  rehypeStreamingWords("$x$", 0)()(tree);
  expect(tree).toEqual(before);
});

test("stream boundaries use UTF-16 offsets and preserve every word and space", () => {
  const tree = {
    type: "root",
    children: [
      {
        type: "text",
        value: "😀 старое новое",
        position: { start: { offset: 0 }, end: { offset: 15 } },
      },
    ],
  };
  remarkWorkspaceFileLines(null)()(tree);
  rehypeStreamingWords("😀 старое новое", 10)()(tree);
  expect(tree).toEqual({
    type: "root",
    children: [
      {
        type: "element",
        tagName: "span",
        properties: { className: ["message__stream-word"] },
        children: [{ type: "text", value: "😀 " }],
      },
      {
        type: "element",
        tagName: "span",
        properties: { className: ["message__stream-word"] },
        children: [{ type: "text", value: "старое " }],
      },
      {
        type: "element",
        tagName: "span",
        properties: { className: ["message__stream-word", "message__stream-word--new"] },
        children: [{ type: "text", value: "новое" }],
      },
    ],
  });
});

test("code stays untouched and decoded entities never receive guessed animation offsets", () => {
  const tree = {
    type: "root",
    children: [
      { type: "element", tagName: "code", children: [{ type: "text", value: "const x = 1;" }] },
      { type: "text", value: "old & new", position: { start: { offset: 0 }, end: { offset: 13 } } },
    ],
  };
  rehypeStreamingWords("old &amp; new", 4)()(tree);
  expect(tree).toEqual({
    type: "root",
    children: [
      { type: "element", tagName: "code", children: [{ type: "text", value: "const x = 1;" }] },
      {
        type: "element",
        tagName: "span",
        properties: { className: ["message__stream-word"] },
        children: [{ type: "text", value: "old " }],
      },
      {
        type: "element",
        tagName: "span",
        properties: { className: ["message__stream-word"] },
        children: [{ type: "text", value: "& " }],
      },
      {
        type: "element",
        tagName: "span",
        properties: { className: ["message__stream-word"] },
        children: [{ type: "text", value: "new" }],
      },
    ],
  });
});
