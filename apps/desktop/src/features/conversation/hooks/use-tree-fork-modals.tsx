import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type Dispatch,
  type SetStateAction,
} from "react";
import type { SessionTreeSnapshot } from "@pi-gui/session-driver/types";
import {
  type AppView,
  type DesktopAppState,
  type ForkThreadInput,
  type NewThreadEnvironment,
  type SessionRecord,
  type WorkspaceRecord,
} from "../../../../contracts/desktop-state";
import type { ReplayMessageAction } from "../timeline-item";
import { applySnapshotIfNewer, updateSnapshot } from "../../../app/desktop-app-state";
import type { PiDesktopApi } from "../../../../contracts/ipc";
import { resolveRepoWorkspaceId } from "../../../../contracts/workspace-roots";

interface TreeModalState {
  readonly open: boolean;
  readonly loading: boolean;
  readonly submitting: boolean;
  readonly tree?: SessionTreeSnapshot;
  readonly error?: string;
}

interface ForkModalState {
  readonly open: boolean;
  readonly submitting: boolean;
  readonly sourceMessageIndex: number;
  readonly messagePreview?: string;
  readonly error?: string;
}

/**
 * Composer draft after a tree navigation: an empty local composer adopts the
 * editor text from the replayed message, otherwise the target session's
 * persisted draft wins.
 */
export function resolvedNavigateComposerDraft(
  currentDraft: string,
  editorText: string | undefined,
  persistedDraft: string,
): string {
  return !currentDraft.trim() && editorText ? editorText : persistedDraft;
}

interface UseTreeForkModalsParams {
  readonly api: PiDesktopApi | undefined;
  readonly snapshot: DesktopAppState | null;
  readonly setSnapshot: Dispatch<SetStateAction<DesktopAppState | null>>;
  readonly selectedWorkspace: WorkspaceRecord | undefined;
  readonly selectedSession: SessionRecord | undefined;
  readonly selectedSessionKey: string;
  readonly rootWorkspace: WorkspaceRecord | undefined;
  readonly activeView: AppView | undefined;
  readonly composerDraft: string;
  readonly flushComposerDraft: () => void;
  readonly setComposerDraft: Dispatch<SetStateAction<string>>;
  readonly focusComposer: () => void;
}

export function useTreeForkModals(params: UseTreeForkModalsParams) {
  const {
    api,
    snapshot,
    setSnapshot,
    selectedWorkspace,
    selectedSession,
    selectedSessionKey,
    rootWorkspace,
    activeView,
    composerDraft,
    flushComposerDraft,
    setComposerDraft,
    focusComposer,
  } = params;

  const [treeModalState, setTreeModalState] = useState<TreeModalState>({
    open: false,
    loading: false,
    submitting: false,
  });
  // The composer draft is held while the tree modal is open and restored on cancel,
  // so opening the modal cannot lose an in-progress draft.
  const draftBeforeTreeModalRef = useRef("");
  const replayInFlightRef = useRef(false);
  const [forkModalState, setForkModalState] = useState<ForkModalState>({
    open: false,
    submitting: false,
    sourceMessageIndex: -1,
  });

  const closeTreeModal = useCallback(() => {
    setTreeModalState((current) =>
      current.submitting
        ? current
        : {
            open: false,
            loading: false,
            submitting: false,
          },
    );
    setComposerDraft(draftBeforeTreeModalRef.current);
    draftBeforeTreeModalRef.current = "";
    focusComposer();
  }, [focusComposer, setComposerDraft]);

  const openTreeModal = useCallback(() => {
    if (!api || !selectedWorkspace || !selectedSession) {
      return;
    }

    setTreeModalState({
      open: true,
      loading: true,
      submitting: false,
    });
    // Land the debounced write first, then hold the text for the cancel path.
    flushComposerDraft();
    draftBeforeTreeModalRef.current = composerDraft;
    setComposerDraft("");

    void api
      .getSessionTree({
        workspaceId: selectedWorkspace.id,
        sessionId: selectedSession.id,
      })
      .then((tree) => {
        setTreeModalState({
          open: true,
          loading: false,
          submitting: false,
          tree,
        });
      })
      .catch((error) => {
        setTreeModalState({
          open: true,
          loading: false,
          submitting: false,
          error: error instanceof Error ? error.message : String(error),
        });
      });
  }, [
    api,
    selectedSession,
    selectedWorkspace,
    setComposerDraft,
    composerDraft,
    flushComposerDraft,
  ]);

  const navigateTreeSelection = useCallback(
    (
      targetId: string,
      options?: { readonly summarize?: boolean; readonly customInstructions?: string },
    ) => {
      if (!api || !selectedWorkspace || !selectedSession) {
        return;
      }

      setTreeModalState((current) => ({ ...current, submitting: true, error: undefined }));
      void api
        .navigateSessionTree(
          {
            workspaceId: selectedWorkspace.id,
            sessionId: selectedSession.id,
          },
          targetId,
          options,
        )
        .then(({ state, result }) => {
          applySnapshotIfNewer(setSnapshot, state);
          setTreeModalState({
            open: false,
            loading: false,
            submitting: false,
          });
          setComposerDraft((current) =>
            resolvedNavigateComposerDraft(current, result.editorText, state.composerDraft),
          );
          draftBeforeTreeModalRef.current = "";
          focusComposer();
        })
        .catch((error) => {
          setTreeModalState((current) => ({
            ...current,
            submitting: false,
            error: error instanceof Error ? error.message : String(error),
          }));
        });
    },
    [api, selectedSession, selectedWorkspace, setSnapshot, setComposerDraft, focusComposer],
  );

  const closeForkModal = useCallback(() => {
    setForkModalState((current) =>
      current.submitting
        ? current
        : {
            open: false,
            submitting: false,
            sourceMessageIndex: -1,
          },
    );
  }, []);

  const openForkModal = useCallback(
    (sourceMessageIndex: number, preview?: string) => {
      if (!api || !selectedWorkspace || !selectedSession) {
        return;
      }
      const trimmed = preview?.trim();
      setForkModalState({
        open: true,
        submitting: false,
        sourceMessageIndex,
        messagePreview: trimmed ? trimmed.slice(0, 280) : undefined,
      });
    },
    [api, selectedSession, selectedWorkspace],
  );

  const handleForkSubmit = useCallback(
    (environment: NewThreadEnvironment) => {
      if (!api || !selectedWorkspace || !selectedSession) {
        return;
      }
      const rootWorkspaceId =
        (snapshot
          ? resolveRepoWorkspaceId(snapshot.workspaces, selectedWorkspace.id)
          : undefined) ?? selectedWorkspace.id;
      const input: ForkThreadInput = {
        sourceWorkspaceId: selectedWorkspace.id,
        sourceSessionId: selectedSession.id,
        rootWorkspaceId,
        environment,
        sourceMessageIndex: forkModalState.sourceMessageIndex,
        position: "after",
      };
      setForkModalState((current) => ({ ...current, submitting: true, error: undefined }));
      void api
        .forkThread(input)
        .then((state) => {
          applySnapshotIfNewer(setSnapshot, state);
          setForkModalState({
            open: false,
            submitting: false,
            sourceMessageIndex: -1,
          });
          focusComposer();
        })
        .catch((error) => {
          setForkModalState((current) => ({
            ...current,
            submitting: false,
            error: error instanceof Error ? error.message : String(error),
          }));
        });
    },
    [
      api,
      forkModalState.sourceMessageIndex,
      selectedSession,
      selectedWorkspace,
      snapshot,
      setSnapshot,
      focusComposer,
    ],
  );

  const replayMessage = useCallback<ReplayMessageAction>(
    async ({ index, message }, regenerate) => {
      if (
        !api ||
        !selectedWorkspace ||
        !selectedSession ||
        selectedSession.status === "running" ||
        replayInFlightRef.current
      ) {
        return;
      }
      replayInFlightRef.current = true;
      try {
        const { state, result } = await api.navigateSessionTree(
          { workspaceId: selectedWorkspace.id, sessionId: selectedSession.id },
          message.sourceMessageId ?? "",
          { summarize: false, ...(message.sourceMessageId ? {} : { sourceMessageIndex: index }) },
        );
        if (state.lastError) throw new Error(state.lastError);
        if (result.cancelled || result.aborted) return;
        applySnapshotIfNewer(setSnapshot, state);
        setComposerDraft(regenerate ? "" : (result.editorText ?? message.text));

        for (const attachment of state.composerAttachments) {
          const detached = await updateSnapshot(setSnapshot, () =>
            api.removeComposerAttachment(attachment.id),
          );
          if (detached.lastError) throw new Error(detached.lastError);
        }

        const attachments = message.attachments;
        if (attachments?.length) {
          const attached = await updateSnapshot(setSnapshot, () =>
            api.addComposerAttachments(
              attachments.map((attachment, index) => ({
                ...attachment,
                id: `replay-${message.id}-${index}`,
                name: attachment.name ?? `Attachment ${index + 1}`,
              })),
            ),
          );
          if (attached.lastError) throw new Error(attached.lastError);
        }
        if (regenerate) {
          const result = await updateSnapshot(setSnapshot, () => api.submitComposer(message.text));
          if (result.lastError) throw new Error(result.lastError);
        } else {
          focusComposer();
        }
      } finally {
        replayInFlightRef.current = false;
      }
    },
    [api, selectedWorkspace, selectedSession, setSnapshot, setComposerDraft, focusComposer],
  );

  const deleteMessage = useCallback(
    async (messageId: string) => {
      if (!api || !selectedWorkspace || !selectedSession || selectedSession.status === "running")
        return;
      const state = await updateSnapshot(setSnapshot, () =>
        api.deleteMessage(
          { workspaceId: selectedWorkspace.id, sessionId: selectedSession.id },
          messageId,
        ),
      );
      if (state.lastError) throw new Error(state.lastError);
    },
    [api, selectedWorkspace, selectedSession, setSnapshot],
  );

  useEffect(() => {
    setTreeModalState((current) =>
      current.open
        ? {
            open: false,
            loading: false,
            submitting: false,
          }
        : current,
    );
  }, [selectedSessionKey, activeView]);

  return {
    treeModalState,
    forkModalState,
    closeTreeModal,
    openTreeModal,
    navigateTreeSelection,
    closeForkModal,
    openForkModal,
    handleForkSubmit,
    replayMessage: selectedSession?.status === "running" ? undefined : replayMessage,
    deleteMessage: selectedSession?.status === "running" ? undefined : deleteMessage,
    canUseWorktree: Boolean(rootWorkspace),
  };
}
