import { useEffect, useSyncExternalStore } from "react";
import type { SyntaxThemeId } from "../../contracts/theme";

export const MAX_HIGHLIGHTED_LINES = 500;

export interface HighlightToken {
  readonly content: string;
  readonly color?: string;
  readonly fontStyle?: "italic";
}

export type HighlightLine = readonly HighlightToken[];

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

export function extensionToLanguage(filePath: string): string | undefined {
  const dotIndex = filePath.lastIndexOf(".");
  if (dotIndex < 0) return undefined;
  const ext = filePath.slice(dotIndex + 1).toLowerCase();
  return EXTENSION_TO_LANGUAGE[ext];
}

type SyntaxHighlightEngine = typeof import("./syntax-highlight-engine");

let engine: SyntaxHighlightEngine | undefined;
let loading: Promise<void> | undefined;
let highlighterLoaded = false;
const readyListeners = new Set<() => void>();

function ensureHighlighter(): Promise<void> {
  if (loading) return loading;
  loading = import("./syntax-highlight-engine").then(
    async (loaded) => {
      await loaded.highlighterReady;
      engine = loaded;
      highlighterLoaded = loaded.isHighlighterReady();
      for (const listener of readyListeners) listener();
    },
    (error: unknown) => {
      console.error("[renderer] syntax highlighter failed to load", error);
    },
  );
  return loading;
}

/**
 * Thenable kept for callers/tests that await readiness. Loading starts only when
 * awaited, not when the lightweight module is imported during startup.
 */
export const highlighterReady = {
  then<TResult1 = void, TResult2 = never>(
    onfulfilled?: ((value: void) => TResult1 | PromiseLike<TResult1>) | null,
    onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null,
  ): Promise<TResult1 | TResult2> {
    return ensureHighlighter().then(onfulfilled, onrejected);
  },
  catch<TResult = never>(
    onrejected?: ((reason: unknown) => TResult | PromiseLike<TResult>) | null,
  ): Promise<void | TResult> {
    return ensureHighlighter().catch(onrejected);
  },
  finally(onfinally?: (() => void) | null): Promise<void> {
    return ensureHighlighter().finally(onfinally);
  },
} as Promise<void>;

/** Re-renders the caller once the lazy highlighter has loaded. */
export function useHighlighterReady(): boolean {
  useEffect(() => {
    void ensureHighlighter().catch(() => undefined);
  }, []);
  return useSyncExternalStore(
    (listener) => {
      readyListeners.add(listener);
      return () => {
        readyListeners.delete(listener);
      };
    },
    () => highlighterLoaded,
  );
}

/** Coloured tokens for one line, or null until the lazy highlighter has loaded. */
export function highlightLine(
  line: string,
  language: string,
  theme: SyntaxThemeId,
): HighlightLine | null {
  return engine?.highlightLine(line, language, theme) ?? null;
}
