/** UTF-16 offsets, end-exclusive, into the unmodified draft. */
interface HighlightToken {
  from: number;
  to: number;
  kind: "skill" | "mention" | "link" | "code";
}

const WHITESPACE = /\s/u;
const SLASH_NAME = /\S+/y;
const URL = /([a-z][a-z\d+.-]*):\/\/[^\s<>"'`]*/iy;
const MENTION_PATH = /[^\s@"'`<>]+/y;
const SPAN_END = /`+|\r?\n(?=[\t ]*\r?\n| {0,3}(?:`{3}|~{3}))/g;
const FENCE_END = /^ {0,3}(`{3,}|~{3,})[\t ]*(?=\r?$)/gm;
const LINE_END = /[\r\n]/g;
const PROSE_BOUNDARY = /[([{<=]/u;

function matchAt(pattern: RegExp, text: string, from: number): RegExpExecArray | null {
  pattern.lastIndex = from;
  return pattern.exec(text);
}

function codeSpanEnd(text: string, endOfRun: number, width: number): number {
  SPAN_END.lastIndex = endOfRun;
  for (let close = SPAN_END.exec(text); close && close[0][0] === "`"; close = SPAN_END.exec(text)) {
    if (close[0].length === width) return SPAN_END.lastIndex;
  }
  return matchAt(LINE_END, text, endOfRun)?.index ?? text.length;
}

function codeFenceEnd(text: string, from: number, endOfRun: number): number | undefined {
  if (endOfRun - from < 3) return undefined;
  const lineStart = text.lastIndexOf("\n", from - 1) + 1;
  if (from - lineStart > 3 || /[^ ]/.test(text.slice(lineStart, from))) return undefined;
  const openingLineEnd = matchAt(LINE_END, text, endOfRun)?.index ?? text.length;
  const marker = text[from];
  if (marker === "`") {
    const nextBacktick = text.indexOf("`", endOfRun);
    if (nextBacktick !== -1 && nextBacktick < openingLineEnd) return undefined;
  }
  FENCE_END.lastIndex = openingLineEnd;
  for (let close = FENCE_END.exec(text); close; close = FENCE_END.exec(text)) {
    const run = close[1]!;
    if (run[0] === marker && run.length >= endOfRun - from) return FENCE_END.lastIndex;
  }
  return text.length;
}

/**
 * Paint ranges only, in source order, including each token's delimiters.
 * Command names are lowercased, slash-prefixed entries from the composer catalog.
 */
export function composerHighlightTokens(
  text: string,
  commandNames: ReadonlySet<string>,
): HighlightToken[] {
  const tokens: HighlightToken[] = [];

  for (let from = 0; from < text.length;) {
    const char = text[from];
    const previous = text[from - 1] ?? "";
    const wordStart = from === 0 || WHITESPACE.test(previous);
    const proseStart = wordStart || PROSE_BOUNDARY.test(previous);
    let to = from + 1;
    let kind: HighlightToken["kind"] | undefined;

    if (char === "`" || char === "~") {
      while (text[to] === char) to++;
      const fenceEnd = codeFenceEnd(text, from, to);
      if (fenceEnd !== undefined) {
        to = fenceEnd;
        kind = "code";
      } else if (char === "`") {
        to = codeSpanEnd(text, to, to - from);
        kind = "code";
      }
    } else if (wordStart && char === "/") {
      const name = matchAt(SLASH_NAME, text, to)?.[0];
      if (name && commandNames.has(`/${name.toLowerCase()}`)) {
        to += name.length;
        kind = "skill";
      }
    } else if (proseStart && char === "@") {
      // The mention menu inserts bare paths and quotes paths that contain spaces.
      const quote = text[to];
      if (quote === '"' || quote === "'") {
        const close = text.indexOf(quote, to + 1);
        const lineBreak = matchAt(LINE_END, text, to)?.index ?? text.length;
        if (close !== -1 && close < lineBreak) {
          to = close + 1;
          kind = "mention";
        }
      } else {
        const path = matchAt(MENTION_PATH, text, to)?.[0];
        if (path) {
          to += path.length;
          kind = "mention";
        }
      }
    } else if (proseStart) {
      const url = matchAt(URL, text, from);
      if (url) {
        to = URL.lastIndex;
        kind = "link";
      }
    }

    if (kind) tokens.push({ from, to, kind });
    from = to;
  }
  return tokens;
}
