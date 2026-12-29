import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { buildPullReviewPrompt } from "../../../contracts/github-pr";
import type { PiDesktopApi } from "../../../contracts/ipc";
import { trapDialogFocus } from "../../ui/dialog-focus";
import { PullRequestIcon } from "../../ui/icons";

/** Fetches a PR diff with a read-only token and asks the agent to review the saved diff. */
export function PrReviewDialog({
  api,
  onClose,
  onAddToChat,
}: {
  readonly api: PiDesktopApi;
  readonly onClose: () => void;
  readonly onAddToChat: (text: string) => void;
}) {
  const [reference, setReference] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const dialogRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    dialogRef.current?.querySelector<HTMLInputElement>(".pr-review__input")?.focus();
  }, []);

  useEffect(() => {
    const onEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      onClose();
    };
    window.addEventListener("keydown", onEscape);
    return () => window.removeEventListener("keydown", onEscape);
  }, [onClose]);

  const submit = async () => {
    if (busy || !reference.trim()) return;
    setBusy(true);
    setError(undefined);
    try {
      const review = await api.fetchPullRequest(reference);
      onAddToChat(buildPullReviewPrompt(review));
      onClose();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  };

  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Tab") trapDialogFocus(event, dialogRef.current);
  };

  return createPortal(
    <div
      aria-label="Review pull request"
      aria-modal="true"
      className="pr-review"
      data-testid="pr-review"
      onKeyDown={onKeyDown}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
      ref={dialogRef}
      role="dialog"
      tabIndex={-1}
    >
      <h2>Review pull request</h2>
      <p className="pr-review__note">
        Paste a GitHub PR URL or <code>owner/repo#number</code>. Requires GITHUB_TOKEN or GH_TOKEN.
        The diff is saved in <code>.pi/pr-review</code> and reviewed locally; nothing is posted.
      </p>
      <form
        className="pr-review__form"
        onSubmit={(event) => {
          event.preventDefault();
          submit().catch((cause: unknown) =>
            setError(cause instanceof Error ? cause.message : String(cause)),
          );
        }}
      >
        <input
          aria-label="Pull request"
          className="pr-review__input"
          data-testid="pr-review-input"
          placeholder="https://github.com/owner/repo/pull/123"
          spellCheck={false}
          value={reference}
          onChange={(event) => setReference(event.target.value)}
        />
        <button
          className="button button--primary"
          data-testid="pr-review-fetch"
          disabled={!reference.trim() || busy}
          type="submit"
        >
          <PullRequestIcon />
          {busy ? "Fetching…" : "Fetch & review"}
        </button>
      </form>
      {error ? (
        <p className="pr-review__error" data-testid="pr-review-error" role="alert">
          {error}
        </p>
      ) : null}
    </div>,
    document.body,
  );
}
