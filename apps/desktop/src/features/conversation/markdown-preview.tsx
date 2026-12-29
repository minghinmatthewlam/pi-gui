import { useEffect, useMemo, useRef, useState } from "react";
import { CheckIcon, CopyIcon } from "../../ui/icons";
import { useCopyFeedback } from "../../ui/use-copy-feedback";
import { buildPreviewDocument, type PreviewKind } from "./markdown-media";
import { parseWorkspacePath, type WorkspaceFileLine } from "./workspace-file-line";

/**
 * Fenced html/svg preview block. The iframe runs scripts only inside an opaque-origin sandbox
 * with a CSP that blocks network, forms and child frames; links are handed to the app host.
 */
export function MarkdownPreview({
  kind,
  code,
  workspacePath,
  onOpenWorkspaceFileLine,
}: {
  readonly kind: PreviewKind;
  readonly code: string;
  readonly workspacePath?: string;
  readonly onOpenWorkspaceFileLine?: (target: WorkspaceFileLine) => void;
}) {
  const [showSource, setShowSource] = useState(false);
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const copy = useCopyFeedback();
  const documentSource = useMemo(() => buildPreviewDocument(kind, code), [kind, code]);

  useEffect(() => {
    const handleMessage = (event: MessageEvent) => {
      if (event.source !== iframeRef.current?.contentWindow) return;
      const data = event.data as { readonly type?: unknown; readonly href?: unknown } | null;
      if (!data || data.type !== "pi-gui-preview-link" || typeof data.href !== "string") return;
      const href = data.href.trim().slice(0, 2048);
      if (!href || href.startsWith("#")) return;
      if (/^https?:\/\//i.test(href)) {
        void (window.piApp?.openExternal?.(href) ?? Promise.resolve()).catch(() => undefined);
        return;
      }
      if (/^(?:javascript|data|file|vbscript):/i.test(href)) return;
      let decoded = href;
      try {
        decoded = decodeURI(href);
      } catch {
        // Use the raw destination; the path parser still validates it.
      }
      const file = workspacePath ? parseWorkspacePath(decoded, workspacePath, "explicit") : null;
      if (file) onOpenWorkspaceFileLine?.(file);
    };
    window.addEventListener("message", handleMessage);
    return () => window.removeEventListener("message", handleMessage);
  }, [onOpenWorkspaceFileLine, workspacePath]);

  const label = kind === "svg" ? "SVG preview" : "HTML preview";
  return (
    <div className="message-preview" data-preview-kind={kind} data-testid="markdown-preview">
      <div className="message-preview__toolbar">
        <span className="message-preview__label">{label}</span>
        <span className="message-preview__actions">
          <button
            aria-pressed={showSource}
            className="message-preview__toggle"
            data-testid="markdown-preview-toggle"
            title={showSource ? `Show ${label.toLowerCase()}` : "Show source"}
            type="button"
            onClick={() => setShowSource((current) => !current)}
          >
            {showSource ? "Preview" : "Source"}
          </button>
          <span role="status" aria-label={copy.notice} />
          <button
            aria-label="Copy preview code"
            className="icon-button"
            data-testid="markdown-preview-copy"
            data-copy-state={copy.state}
            title={copy.notice || "Copy code"}
            type="button"
            onClick={() => {
              void copy.copy(code);
            }}
          >
            {copy.state === "copied" ? (
              <CheckIcon />
            ) : copy.state === "error" ? (
              <span aria-hidden="true">!</span>
            ) : (
              <CopyIcon />
            )}
          </button>
        </span>
      </div>
      {showSource ? (
        <pre className="message-preview__source" data-testid="markdown-preview-source">
          <code>{code}</code>
        </pre>
      ) : (
        <iframe
          className="message-preview__frame"
          data-testid={`markdown-${kind}-preview`}
          ref={iframeRef}
          sandbox="allow-scripts"
          srcDoc={documentSource}
          title={label}
        />
      )}
    </div>
  );
}
