import { Fragment, type RefObject, useLayoutEffect, useMemo, useRef } from "react";
import { composerHighlightTokens } from "./composer-highlight";

/**
 * Paint-only mirror behind the composer textarea. The textarea keeps caret,
 * selection, IME and submission; this layer only recolors the glyphs it shows.
 */
export function ComposerHighlightOverlay({
  text,
  commandNames,
  textareaRef,
}: {
  text: string;
  commandNames: ReadonlySet<string>;
  textareaRef: RefObject<HTMLTextAreaElement | null>;
}) {
  const tokens = useMemo(() => composerHighlightTokens(text, commandNames), [text, commandNames]);
  const mirrorRef = useRef<HTMLDivElement>(null);
  const hasPaint = tokens.length > 0;
  useLayoutEffect(() => {
    const textarea = textareaRef.current;
    const mirror = mirrorRef.current;
    if (!textarea || !mirror) return;
    const syncScroll = () => {
      mirror.scrollTop = textarea.scrollTop;
      mirror.scrollLeft = textarea.scrollLeft;
    };
    syncScroll();
    textarea.addEventListener("scroll", syncScroll);
    return () => textarea.removeEventListener("scroll", syncScroll);
  }, [hasPaint, textareaRef]);

  if (!hasPaint) return null;
  let end = 0;
  return (
    <div ref={mirrorRef} className="composer__highlight-overlay" aria-hidden="true">
      {tokens.map(({ from, to, kind }) => {
        const before = text.slice(end, from);
        end = to;
        return (
          <Fragment key={from}>
            {before}
            <span className="composer-highlight-token" data-kind={kind}>
              {text.slice(from, to)}
            </span>
          </Fragment>
        );
      })}
      {text.slice(end)}
      {text.endsWith("\n") ? "\u200b" : null}
    </div>
  );
}
