import { useEffect, useId, useRef, useState } from "react";
import { useActiveTheme } from "../../ui/active-theme";
import { CheckIcon, CopyIcon } from "../../ui/icons";
import { useCopyFeedback } from "../../ui/use-copy-feedback";

type MermaidModule = typeof import("mermaid").default;

type RenderState =
  | { readonly status: "loading" }
  | { readonly status: "ready"; readonly svg: string }
  | { readonly status: "error"; readonly message: string };

const RENDER_DEBOUNCE_MS = 150;

/** Renders a fenced mermaid block to sanitized SVG using a lazily loaded local Mermaid bundle. */
export function MarkdownMermaid({ code }: { readonly code: string }) {
  const [showSource, setShowSource] = useState(false);
  const [state, setState] = useState<RenderState>({ status: "loading" });
  const id = `mermaid-${useId().replace(/[^a-zA-Z0-9_-]/g, "")}`;
  const renderSeq = useRef(0);
  const copy = useCopyFeedback();
  const theme = useActiveTheme();

  useEffect(() => {
    let cancelled = false;
    setState({ status: "loading" });
    // Streamed replies update the fence on every token; wait until it settles before a heavy render.
    const timer = window.setTimeout(() => {
      const renderId = `${id}-${(renderSeq.current += 1)}`;
      void (async () => {
        try {
          const mermaid: MermaidModule = (await import("mermaid")).default;
          if (cancelled) return;
          const tokens = theme.tokens;
          mermaid.initialize({
            startOnLoad: false,
            securityLevel: "strict",
            theme: "base",
            themeVariables: {
              darkMode: theme.variant === "dark",
              background: tokens["--main"] || "#ffffff",
              primaryColor: tokens["--surface-muted"] || "#eef2f7",
              primaryTextColor: tokens["--text-strong"] || "#111827",
              primaryBorderColor: tokens["--line"] || "#cbd5e1",
              lineColor: tokens["--muted-strong"] || "#475569",
              secondaryColor: tokens["--surface"] || "#f8fafc",
              tertiaryColor: tokens["--main"] || "#ffffff",
            },
          });
          const rendered = await mermaid.render(renderId, code);
          if (!cancelled) setState({ status: "ready", svg: rendered.svg });
        } catch (error) {
          if (!cancelled) {
            setState({
              status: "error",
              message: error instanceof Error ? error.message : String(error),
            });
          }
        } finally {
          document.getElementById(renderId)?.remove();
          document.getElementById(`d${renderId}`)?.remove();
        }
      })().catch(() => undefined);
    }, RENDER_DEBOUNCE_MS);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [code, id, theme]);

  return (
    <div className="message-preview message-mermaid" data-testid="markdown-mermaid">
      <div className="message-preview__toolbar">
        <span className="message-preview__label">Mermaid</span>
        <span className="message-preview__actions">
          <button
            aria-pressed={showSource}
            className="message-preview__toggle"
            data-testid="markdown-mermaid-toggle"
            title={showSource ? "Show diagram" : "Show source"}
            type="button"
            onClick={() => setShowSource((current) => !current)}
          >
            {showSource ? "Diagram" : "Source"}
          </button>
          <button
            aria-label="Copy mermaid source"
            className="icon-button"
            data-copy-state={copy.state}
            title={copy.notice || "Copy code"}
            type="button"
            onClick={() => {
              void copy.copy(code);
            }}
          >
            {copy.state === "copied" ? <CheckIcon /> : <CopyIcon />}
          </button>
        </span>
      </div>
      {showSource ? (
        <pre className="message-preview__source" data-testid="markdown-mermaid-source">
          <code>{code}</code>
        </pre>
      ) : state.status === "loading" ? (
        <div
          className="message-mermaid__status"
          data-testid="markdown-mermaid-loading"
          role="status"
        >
          Rendering diagram…
        </div>
      ) : state.status === "error" ? (
        <div className="message-mermaid__error" data-testid="markdown-mermaid-error" role="alert">
          <p>Mermaid could not render this diagram.</p>
          <p className="message-mermaid__error-detail">{state.message}</p>
          <pre className="message-preview__source">
            <code>{code}</code>
          </pre>
        </div>
      ) : (
        <div
          className="message-mermaid__svg"
          data-testid="markdown-mermaid-svg"
          dangerouslySetInnerHTML={{ __html: state.svg }}
        />
      )}
    </div>
  );
}
