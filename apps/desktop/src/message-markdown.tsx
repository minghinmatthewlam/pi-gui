import { isValidElement, useEffect, useRef, useState, type ReactNode } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { CopyIcon } from "./icons";

const REMARK_PLUGINS = [remarkGfm];
const COPIED_FEEDBACK_MS = 1600;

/** Source text of a rendered code node, without ReactMarkdown's trailing newline. */
function extractCodeText(node: ReactNode): string {
  if (typeof node === "string") {
    return node;
  }
  if (typeof node === "number") {
    return String(node);
  }
  if (Array.isArray(node)) {
    return node.map(extractCodeText).join("");
  }
  if (isValidElement<{ children?: ReactNode }>(node)) {
    return extractCodeText(node.props.children);
  }
  return "";
}

/**
 * Fenced code block with a copy affordance in its top-right corner. The button
 * stays invisible until the block is hovered or the button itself is focused, so
 * it never competes with the code text.
 */
function CodeBlock({ children }: { readonly children?: ReactNode }) {
  const [copied, setCopied] = useState(false);
  const resetTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(
    () => () => {
      if (resetTimerRef.current !== null) {
        clearTimeout(resetTimerRef.current);
      }
    },
    [],
  );

  const handleCopy = () => {
    void navigator.clipboard
      .writeText(extractCodeText(children).replace(/\n$/, ""))
      .then(() => {
        setCopied(true);
        if (resetTimerRef.current !== null) {
          clearTimeout(resetTimerRef.current);
        }
        resetTimerRef.current = setTimeout(() => {
          resetTimerRef.current = null;
          setCopied(false);
        }, COPIED_FEEDBACK_MS);
      })
      .catch((error: unknown) => {
        console.error("[renderer] navigator.clipboard.writeText failed", error);
      });
  };

  return (
    <div className="code-block">
      <button
        aria-label={copied ? "Copied" : "Copy code"}
        className={`icon-button code-block__copy ${copied ? "code-block__copy--copied" : ""}`}
        data-testid="code-block-copy"
        type="button"
        onClick={handleCopy}
      >
        {copied ? (
          <span className="code-block__copied" role="status">
            Copied
          </span>
        ) : (
          <CopyIcon />
        )}
      </button>
      <pre>{children}</pre>
    </div>
  );
}

const MARKDOWN_COMPONENTS = {
  code: ({ className, children }: { className?: string; children?: ReactNode }) => (
    <code className={className}>{extractCodeText(children).replace(/\n$/, "")}</code>
  ),
  pre: ({ children }: { children?: ReactNode }) => <CodeBlock>{children}</CodeBlock>,
  a: ({ href, children }: { href?: string; children?: ReactNode }) => (
    <a href={href} rel="noreferrer" target="_blank">
      {children}
    </a>
  ),
  table: ({ children }: { children?: ReactNode }) => (
    <div className="message__table-scroll">
      <table>{children}</table>
    </div>
  ),
} as const;

export function MessageMarkdown({ text }: { readonly text: string }) {
  return (
    <div className="message__content">
      <ReactMarkdown remarkPlugins={REMARK_PLUGINS} components={MARKDOWN_COMPONENTS}>
        {text}
      </ReactMarkdown>
    </div>
  );
}
