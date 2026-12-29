import { LRUCache } from "lru-cache";
import { createHighlighterCore, type HighlighterCore } from "shiki/core";
import { createOnigurumaEngine } from "shiki/engine/oniguruma";
import type { SyntaxThemeId } from "../../contracts/theme";
import type { HighlightLine, HighlightToken } from "./syntax-highlight";
import { syntaxLanguages, syntaxThemes } from "./syntax-themes";

/*
 * Heavy shiki engine, grammars, themes and wasm. Loaded on demand by
 * ./syntax-highlight the first time a code surface mounts, so the composer
 * cold start does not parse or execute it.
 */
let highlighter: HighlighterCore | null = null;

export const highlighterReady: Promise<void> = createHighlighterCore({
  themes: Object.values(syntaxThemes),
  langs: syntaxLanguages,
  engine: createOnigurumaEngine(import("shiki/wasm")),
}).then(
  (created) => {
    highlighter = created;
    warmGrammars(created);
  },
  (error: unknown) => {
    console.error("[renderer] syntax highlighter failed to load", error);
  },
);

const EXTENSION_TO_LANGUAGE: Readonly<Record<string, string>> = {
  ts: "typescript",
  mts: "typescript",
  cts: "typescript",
  tsx: "tsx",
  js: "javascript",
  mjs: "javascript",
  cjs: "javascript",
  jsx: "tsx",
  json: "json",
  py: "python",
  sh: "bash",
  bash: "bash",
  zsh: "bash",
};

function warmGrammars(created: HighlighterCore): void {
  const idle =
    typeof requestIdleCallback === "function"
      ? requestIdleCallback
      : (callback: () => void) => setTimeout(callback, 0);
  const pending = Object.values(EXTENSION_TO_LANGUAGE).filter(
    (language, index, all) => all.indexOf(language) === index,
  );
  const warmNext = (): void => {
    const language = pending.shift();
    if (!language) return;
    created.codeToTokensBase("const x = 1", { lang: language, theme: "github-light-default" });
    idle(warmNext);
  };
  idle(warmNext);
}

export function isHighlighterReady(): boolean {
  return highlighter !== null;
}

// TextMate FontStyle.Italic (the enum is not re-exported by shiki).
const ITALIC = 1;

const lineCache = new LRUCache<string, HighlightLine>({ max: 5000 });

/** Coloured tokens for one line, or null until the highlighter has loaded. */
export function highlightLine(
  line: string,
  language: string,
  theme: SyntaxThemeId,
): HighlightLine | null {
  if (!highlighter) return null;
  const cacheKey = `${theme}\0${language}\0${line}`;
  const cached = lineCache.get(cacheKey);
  if (cached) return cached;
  const themeName = syntaxThemes[theme].name ?? theme;
  // The editor foreground is inherited from the surrounding text, so plain
  // tokens carry no colour and follow the app's --code-ink.
  const foreground = highlighter.getTheme(themeName).fg.toLowerCase();
  const tokens = (
    highlighter.codeToTokensBase(line, { lang: language, theme: themeName })[0] ?? []
  ).map((token): HighlightToken => {
    const color = token.color?.toLowerCase();
    return {
      content: token.content,
      ...(color && color !== foreground ? { color } : {}),
      ...(token.fontStyle !== undefined && token.fontStyle & ITALIC
        ? { fontStyle: "italic" as const }
        : {}),
    };
  });
  lineCache.set(cacheKey, tokens);
  return tokens;
}
