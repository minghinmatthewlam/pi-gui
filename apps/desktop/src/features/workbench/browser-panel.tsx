import { useEffect, useRef, useState } from "react";
import { normalizeBrowserUrl } from "../../../contracts/browser-url";
import type { BrowserState, PiDesktopApi } from "../../../contracts/ipc";
import { BrowserPreviewIcon, TargetIcon } from "../../ui/icons";

export interface BrowserPickedElement {
  readonly selector: string;
  readonly tag: string;
  readonly text: string;
  readonly url: string;
}

/**
 * The Browser panel: a full page in the side panel, driven by main through a
 * WebContentsView. The same page is visible to the user and drivable by the agent; any
 * http(s) URL opens without a confirmation. Element picking sends a selector to the
 * composer instead of requiring a screenshot annotation.
 */
export function BrowserPanel({
  api,
  onPickElement,
}: {
  readonly api: PiDesktopApi;
  readonly onPickElement?: (element: BrowserPickedElement) => void;
}) {
  const [draftUrl, setDraftUrl] = useState("");
  const [state, setState] = useState<BrowserState>();
  const [error, setError] = useState<string>();
  const [picking, setPicking] = useState(false);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    const apply = (next: BrowserState) => {
      setState(next);
      // Follow in-page navigation and history moves unless the user is typing.
      if (next.url && document.activeElement !== inputRef.current) setDraftUrl(next.url);
    };
    const unsubscribe = api.onBrowserState(apply);
    api
      .browserGetState()
      .then(apply)
      .catch(() => undefined);
    return unsubscribe;
  }, [api]);

  useEffect(() => {
    if (state?.error) setError(state.error);
  }, [state?.error]);

  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return undefined;
    const sync = () => {
      const rect = stage.getBoundingClientRect();
      if (rect.width < 1 || rect.height < 1) {
        api.browserSetBounds(null).catch(() => undefined);
        return;
      }
      void api
        .browserSetBounds({
          x: Math.round(rect.left),
          y: Math.round(rect.top),
          width: Math.round(rect.width),
          height: Math.round(rect.height),
        })
        .catch(() => undefined);
    };
    sync();
    const observer = new ResizeObserver(sync);
    observer.observe(stage);
    window.addEventListener("resize", sync);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", sync);
      api.browserSetBounds(null).catch(() => undefined);
    };
  }, [api]);

  const go = () => {
    const url = normalizeBrowserUrl(draftUrl);
    if (!url) {
      setError("Browser opens http(s) URLs without credentials; other schemes are refused.");
      return;
    }
    setError(undefined);
    setDraftUrl(url);
    api.browserNavigate(url).catch((cause: unknown) => {
      setError(cause instanceof Error ? cause.message : String(cause));
    });
  };

  const pick = async () => {
    setPicking(true);
    setError(undefined);
    try {
      const picked = await api.browserPick();
      if (picked) onPickElement?.(picked);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setPicking(false);
    }
  };

  return (
    <div className="browser-panel" data-testid="browser-panel">
      <form
        className="browser-panel__bar"
        onSubmit={(event) => {
          event.preventDefault();
          go();
        }}
      >
        <button
          aria-label="Back"
          className="browser-panel__nav"
          data-testid="browser-back"
          disabled={!state?.canGoBack}
          type="button"
          onClick={() => {
            api.browserBack().catch(() => undefined);
          }}
        >
          ‹
        </button>
        <button
          aria-label="Forward"
          className="browser-panel__nav"
          data-testid="browser-forward"
          disabled={!state?.canGoForward}
          type="button"
          onClick={() => {
            api.browserForward().catch(() => undefined);
          }}
        >
          ›
        </button>
        <button
          aria-label="Reload"
          className="browser-panel__nav"
          data-testid="browser-reload"
          disabled={!state?.url}
          type="button"
          onClick={() => {
            api.browserReload().catch(() => undefined);
          }}
        >
          ⟳
        </button>
        <input
          aria-label="Browser URL"
          className="browser-panel__url"
          data-testid="browser-url"
          placeholder="https://example.com"
          ref={inputRef}
          spellCheck={false}
          value={draftUrl}
          onChange={(event) => setDraftUrl(event.target.value)}
        />
        <button className="button" data-testid="browser-go" type="submit">
          Go
        </button>
        <button
          className="button"
          data-testid="browser-pick"
          disabled={!state?.url || picking || !onPickElement}
          type="button"
          onClick={() => {
            pick().catch((cause: unknown) =>
              setError(cause instanceof Error ? cause.message : String(cause)),
            );
          }}
        >
          <TargetIcon />
          {picking ? "Pick an element…" : "Pick element"}
        </button>
      </form>
      {error ? (
        <p className="browser-panel__error" data-testid="browser-error" role="alert">
          {error}
        </p>
      ) : null}
      <div className="browser-panel__stage" ref={stageRef} data-testid="browser-stage">
        {state?.url ? null : (
          <div className="browser-panel__empty">
            <BrowserPreviewIcon />
            <p>Enter an http(s) address. The agent sees and drives this same page.</p>
          </div>
        )}
      </div>
    </div>
  );
}
