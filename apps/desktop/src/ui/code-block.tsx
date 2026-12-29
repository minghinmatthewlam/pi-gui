import { Children, isValidElement, useRef, useState, type ReactNode } from "react";
import { CheckIcon, CloseIcon, CopyIcon } from "./icons";
import { useCopyFeedback } from "./use-copy-feedback";

function codeLanguage(children: ReactNode): string | undefined {
  for (const child of Children.toArray(children)) {
    if (!isValidElement<{ className?: string; children?: ReactNode }>(child)) continue;
    const match = /(?:^|\s)language-([\w+#.-]+)/.exec(child.props.className ?? "");
    if (match) return match[1];
    const nested = codeLanguage(child.props.children);
    if (nested) return nested;
  }
  return undefined;
}

export function CodeBlock({ children }: { readonly children: ReactNode }) {
  const codeRef = useRef<HTMLPreElement>(null);
  const feedback = useCopyFeedback();
  const [wrap, setWrap] = useState(false);
  const language = codeLanguage(children) ?? "text";
  return (
    <div className="message-code">
      <div className="message-code__toolbar">
        <div className="message-code__heading">
          <span className="message-code__language" data-testid="code-language">
            {language}
          </span>
          <button
            aria-label={wrap ? "Disable line wrapping" : "Wrap long lines"}
            aria-pressed={wrap}
            className="message-code__wrap"
            data-testid="code-wrap-toggle"
            title={wrap ? "Disable line wrapping" : "Wrap long lines"}
            type="button"
            onClick={() => setWrap((current) => !current)}
          >
            Wrap
          </button>
        </div>
        <span role="status" aria-label={feedback.notice} />
        <button
          type="button"
          className="icon-button"
          aria-label="Copy code"
          data-copy-state={feedback.state}
          title={feedback.notice || "Copy code"}
          onClick={() => {
            void feedback.copy(codeRef.current?.textContent ?? "");
          }}
        >
          {feedback.state === "copied" ? (
            <CheckIcon />
          ) : feedback.state === "error" ? (
            <CloseIcon />
          ) : (
            <CopyIcon />
          )}
        </button>
      </div>
      <pre className={wrap ? "message-code__pre--wrap" : undefined} ref={codeRef}>
        {children}
      </pre>
    </div>
  );
}
