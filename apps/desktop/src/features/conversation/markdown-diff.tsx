import { InlineDiff } from "../../ui/diff-inline";
import { CheckIcon, CopyIcon, FileIcon } from "../../ui/icons";
import { useCopyFeedback } from "../../ui/use-copy-feedback";
import { diffTargetPath, normalizeDiffSource } from "./markdown-diff-parse";
import { parseWorkspacePath, type WorkspaceFileLine } from "./workspace-file-line";

export function MarkdownDiff({
  code,
  workspacePath,
  onOpenWorkspaceFileLine,
}: {
  readonly code: string;
  readonly workspacePath?: string;
  readonly onOpenWorkspaceFileLine?: (target: WorkspaceFileLine) => void;
}) {
  const copy = useCopyFeedback();
  const targetPath = diffTargetPath(code);
  const target =
    targetPath && workspacePath ? parseWorkspacePath(targetPath, workspacePath, "explicit") : null;
  return (
    <div className="message-diff" data-testid="markdown-diff">
      <div className="message-code__toolbar">
        <div className="message-code__heading">
          <span className="message-code__language">diff</span>
          {targetPath ? <span className="message-diff__path">{targetPath}</span> : null}
        </div>
        <span role="status" aria-label={copy.notice} />
        <span className="message-preview__actions">
          {target && onOpenWorkspaceFileLine ? (
            <button
              className="message-preview__toggle"
              data-testid="markdown-diff-open-file"
              title={`Open ${target.path} in Files`}
              type="button"
              onClick={() => onOpenWorkspaceFileLine(target)}
            >
              <FileIcon />
              Open file
            </button>
          ) : null}
          <button
            aria-label="Copy diff"
            className="icon-button"
            data-copy-state={copy.state}
            title={copy.notice || "Copy diff"}
            type="button"
            onClick={() => {
              void copy.copy(code);
            }}
          >
            {copy.state === "copied" ? <CheckIcon /> : <CopyIcon />}
          </button>
        </span>
      </div>
      <div className="message-diff__body">
        <InlineDiff diff={normalizeDiffSource(code)} />
      </div>
    </div>
  );
}
