import { useEffect, useRef, useState, type Dispatch, type SetStateAction } from "react";
import type {
  DesktopAppState,
  SelectedTranscriptRecord,
  SessionSchemaInfo,
} from "../desktop-state";
import { reuseUnchangedTranscriptMessages } from "../transcript-identity";

export function useDesktopAppState() {
  const [snapshot, setSnapshot] = useState<DesktopAppState | null>(null);
  const [selectedTranscript, setSelectedTranscript] = useState<SelectedTranscriptRecord | null>(
    null,
  );
  const selectedTranscriptRef = useRef<SelectedTranscriptRecord | null>(null);

  useEffect(() => {
    let active = true;
    let receivedPushedTranscript = false;
    const api = window.piApp;
    if (!api) {
      return undefined;
    }

    // The initial getState() can resolve after an early pushed state-changed event; never let a
    // snapshot with a lower revision overwrite a newer one already applied to state.
    const applyState = (incoming: DesktopAppState) => {
      applySnapshotIfNewer(setSnapshot, incoming);
    };

    // Keep unchanged message objects across pushes so memoized timeline rows can skip rendering.
    const applyTranscript = (incoming: SelectedTranscriptRecord | null) => {
      const next = reconcileSelectedTranscript(selectedTranscriptRef.current, incoming);
      selectedTranscriptRef.current = next;
      setSelectedTranscript(next);
    };

    void Promise.all([api.getState(), api.getSelectedTranscript()])
      .then(([state, transcript]) => {
        if (!active) {
          return;
        }
        applyState(state);
        // SelectedTranscriptRecord carries no revision marker, so the stale initial transcript is
        // only applied when no pushed transcript has arrived yet.
        if (!receivedPushedTranscript) {
          applyTranscript(transcript);
        }
      })
      .catch((error: unknown) => {
        console.error("[renderer] getState failed", error);
      });

    const unsubscribeState = api.onStateChanged((state) => {
      if (active) {
        applyState(state);
      }
    });
    const unsubscribeTranscript = api.onSelectedTranscriptChanged((payload) => {
      if (active) {
        receivedPushedTranscript = true;
        applyTranscript(payload);
      }
    });

    return () => {
      active = false;
      unsubscribeState();
      unsubscribeTranscript();
    };
  }, []);

  return [snapshot, setSnapshot, selectedTranscript] as const;
}

/**
 * Reuse the previous transcript record whenever a push carries identical content.
 * Every push crosses the IPC boundary as a fresh object graph, so without this
 * every timeline row would re-render on every delta.
 */
function reconcileSelectedTranscript(
  previous: SelectedTranscriptRecord | null,
  next: SelectedTranscriptRecord | null,
): SelectedTranscriptRecord | null {
  if (!previous || !next) {
    return next;
  }
  if (previous.workspaceId !== next.workspaceId || previous.sessionId !== next.sessionId) {
    return next;
  }

  const transcript = reuseUnchangedTranscriptMessages(previous.transcript, next.transcript);
  if (transcript !== previous.transcript) {
    return { ...next, transcript };
  }
  return isSameSchemaInfo(previous.schemaInfo, next.schemaInfo) ? previous : next;
}

function isSameSchemaInfo(
  a: SessionSchemaInfo | undefined,
  b: SessionSchemaInfo | undefined,
): boolean {
  if (a === b) {
    return true;
  }
  if (!a || !b) {
    return false;
  }
  return (
    a.fileSchemaVersion === b.fileSchemaVersion &&
    a.runtimeSchemaVersion === b.runtimeSchemaVersion &&
    a.writtenByNewerRuntime === b.writtenByNewerRuntime
  );
}

/**
 * Never let a state snapshot with a lower revision overwrite a newer one. IPC
 * responses race the pushed state-changed events: a response is built when the
 * handler returns, but concurrent session events can bump the state (and get
 * pushed) before the response crosses the IPC boundary. Applying the stale
 * response unguarded would silently roll the UI back — e.g. a /name rename
 * right after an aborted run lost its title this way.
 */
export function applySnapshotIfNewer(
  setSnapshot: Dispatch<SetStateAction<DesktopAppState | null>>,
  incoming: DesktopAppState,
): void {
  setSnapshot((current) => (current && incoming.revision < current.revision ? current : incoming));
}

export function updateSnapshot(
  setSnapshot: Dispatch<SetStateAction<DesktopAppState | null>>,
  action: () => Promise<DesktopAppState>,
) {
  return action()
    .then((state) => {
      applySnapshotIfNewer(setSnapshot, state);
      return state;
    })
    .catch((error: unknown) => {
      const message = error instanceof Error ? error.message : String(error);
      setSnapshot((current) => (current ? { ...current, lastError: message } : current));
      // Keep the rejection so callers do not run success-only actions such as clearing drafts.
      throw error;
    });
}
