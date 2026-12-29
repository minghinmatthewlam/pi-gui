import { expect, test } from "@playwright/test";
import { composerHighlightTokens } from "../../src/features/conversation/composer-highlight";

const commands = new Set(["/model", "/compact", "/skill:review"]);
const tokens = (text: string) =>
  composerHighlightTokens(text, commands).map(({ from, to, kind }) => [from, to, kind]);

test("paints known slash commands, mentions, links and code spans", () => {
  expect(tokens("/compact now")).toEqual([[0, 8, "skill"]]);
  expect(tokens("see @src/app.ts and https://example.com/x")).toEqual([
    [4, 15, "mention"],
    [20, 41, "link"],
  ]);
  expect(tokens("run `x = 1` twice")).toEqual([[4, 11, "code"]]);
  expect(tokens('open @"my notes.md" today')).toEqual([[5, 19, "mention"]]);
  expect(tokens("try `/compact` or @x.md")).toEqual([
    [4, 14, "code"],
    [18, 23, "mention"],
  ]);
  expect(tokens("/unknown-command")).toEqual([]);
});

test("paint ranges preserve the original UTF-16 text and token delimiters", () => {
  const text = "🚀 `/compact` then /COMPACT";
  const painted = composerHighlightTokens(text, commands);
  expect(painted.map(({ from, to }) => text.slice(from, to))).toEqual(["`/compact`", "/COMPACT"]);
  expect(painted[0]?.from).toBe(3);
});

test("treats a line-start fence as code without swallowing tokens after a valid closing fence", () => {
  const fence = "~~~md\n@inside.md\n~~`\n/compact\n~~~";
  const draft = `${fence}\n@next.md\nTry \`\`\`literal\`\`\` and /model`;
  expect(
    composerHighlightTokens(draft, commands).map(({ from, to, kind }) => [
      draft.slice(from, to),
      kind,
    ]),
  ).toEqual([
    [fence, "code"],
    ["@next.md", "mention"],
    ["```literal```", "code"],
    ["/model", "skill"],
  ]);
});
