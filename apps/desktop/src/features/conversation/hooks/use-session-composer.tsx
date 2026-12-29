import {
  type ClipboardEvent,
  type Dispatch,
  type DragEvent,
  type KeyboardEvent,
  type MutableRefObject,
  type SetStateAction,
  useRef,
  useState,
} from "react";
import {
  type ComposerImageAttachment,
  type DesktopAppState,
  type SessionRecord,
} from "../../../../contracts/desktop-state";
import type { ClipboardImageRead } from "../../../../contracts/composer-attachments";
import { updateSnapshot } from "../../../app/desktop-app-state";
import {
  extractFilesFromDataTransfer,
  extractImageFilesFromClipboardData,
  handleClipboardImageShortcut,
  readComposerAttachmentsFromFiles,
} from "../composer-attachments";
import { parseTreeComposerCommand } from "../composer-commands";
import { formatAnnotatedPrompt } from "../annotations/annotation-prompt";
import type { TranscriptAnnotations } from "../annotations/use-transcript-annotations";
import type { PiDesktopApi } from "../../../../contracts/ipc";

interface UseSessionComposerParams {
  readonly api: PiDesktopApi | undefined;
  readonly snapshot: DesktopAppState | null;
  readonly setSnapshot: Dispatch<SetStateAction<DesktopAppState | null>>;
  readonly selectedSession: SessionRecord | undefined;
  readonly composerDraft: string;
  readonly setComposerDraft: Dispatch<SetStateAction<string>>;
  readonly composerDraftRef: MutableRefObject<string>;
  readonly composerRef: MutableRefObject<HTMLTextAreaElement | null>;
  readonly requiresModelSelection: boolean;
  readonly openTreeModal: () => void;
  readonly handleMentionKeyDown: (event: KeyboardEvent<HTMLTextAreaElement>) => boolean;
  readonly handleSlashKeyDown: (event: KeyboardEvent<HTMLTextAreaElement>) => boolean;
  readonly newThreadComposerRef: MutableRefObject<HTMLTextAreaElement | null>;
  readonly appendNewThreadAttachment: (attachment: ComposerImageAttachment) => void;
  readonly onNewThreadComposerError: (message: string) => void;
  readonly annotations: TranscriptAnnotations;
  /** Called once a message was accepted for sending, so the chat can follow it. */
  readonly onSubmitted?: () => void;
}

const EMPTY_ID_SET: ReadonlySet<string> = new Set();

export function useSessionComposer(params: UseSessionComposerParams) {
  const {
    api,
    snapshot,
    setSnapshot,
    selectedSession,
    composerDraft,
    setComposerDraft,
    composerDraftRef,
    composerRef,
    requiresModelSelection,
    openTreeModal,
    handleMentionKeyDown,
    handleSlashKeyDown,
    newThreadComposerRef,
    appendNewThreadAttachment,
    onNewThreadComposerError,
    annotations,
    onSubmitted,
  } = params;

  // Attachments optimistically hidden while their submit is in flight. Scoped to the
  // submitted ids (not a blanket flag) because the submit IPC resolves only after the
  // whole agent turn finishes; a blanket flag hid every attachment added mid-run.
  const [submittedAttachmentIds, setSubmittedAttachmentIds] =
    useState<ReadonlySet<string>>(EMPTY_ID_SET);
  const lastSubmitAtRef = useRef(0);
  const snapshotAttachments = snapshot?.composerAttachments ?? [];
  const composerAttachments =
    submittedAttachmentIds.size === 0
      ? snapshotAttachments
      : snapshotAttachments.filter((attachment) => !submittedAttachmentIds.has(attachment.id));

  const clearSubmittedAttachmentIds = (submittedIds: ReadonlySet<string>) => {
    // Only clear this submit's ids; a newer overlapping submit may own the state now.
    setSubmittedAttachmentIds((current) => (current === submittedIds ? EMPTY_ID_SET : current));
  };

  const stopCurrentRun = () => {
    if (!api || selectedSession?.status !== "running") return;
    void updateSnapshot(setSnapshot, () => api.cancelCurrentRun()).catch((error: unknown) => {
      console.error("[renderer] cancelCurrentRun failed", error);
    });
  };

  const submitComposerDraft = () => {
    if (!api || !selectedSession) {
      return;
    }

    const hasComposerInput =
      composerDraft.trim().length > 0 ||
      composerAttachments.length > 0 ||
      annotations.list.length > 0;
    if (selectedSession.status === "running" && !hasComposerInput) {
      // The send button turns into Stop after the draft clears; ignore its second click
      // (or an Enter repeat that raced the submit) so sending does not cancel the run.
      if (Date.now() - lastSubmitAtRef.current < 500) return;
      stopCurrentRun();
      return;
    }

    if (!hasComposerInput) {
      return;
    }
    if (requiresModelSelection) {
      return;
    }

    const treeCommand = parseTreeComposerCommand(composerDraft);
    if (treeCommand?.type === "error") {
      setSnapshot((current) =>
        current
          ? {
              ...current,
              lastError: treeCommand.message,
            }
          : current,
      );
      return;
    }
    if (treeCommand?.type === "tree") {
      openTreeModal();
      return;
    }

    const previousDraft = composerDraft;
    // A slash command keeps its annotations for the next message rather than breaking the command.
    const sentAnnotations = composerDraft.trimStart().startsWith("/") ? null : annotations.take();
    const text = sentAnnotations?.taken.length
      ? formatAnnotatedPrompt(sentAnnotations.taken, previousDraft)
      : previousDraft;
    setComposerDraft("");
    lastSubmitAtRef.current = Date.now();
    const submittedIds = new Set(composerAttachments.map((attachment) => attachment.id));
    if (submittedIds.size > 0) {
      setSubmittedAttachmentIds(submittedIds);
    }
    // The message is accepted; move the transcript to the end so the user sees it.
    onSubmitted?.();
    void (async () => {
      const nextState = await updateSnapshot(setSnapshot, () =>
        api.submitComposer(
          text,
          selectedSession.status === "running" ? { deliverAs: "steer" } : undefined,
        ),
      );
      // A failed send hands the text back as the draft; give back the annotations and the
      // typed text rather than their formatted blocks. A successful send must leave the
      // composer empty even if a stale persisted draft is returned with the snapshot.
      const sendFailed = Boolean(nextState.lastError);
      const hasAnnotations = Boolean(sentAnnotations && sentAnnotations.taken.length > 0);
      const returnedToComposer = sendFailed && hasAnnotations && nextState.composerDraft === text;
      if (returnedToComposer) sentAnnotations?.undo();
      // Only apply the resolved draft if the user hasn't typed into the composer during the
      // in-flight submit; otherwise their new input would be clobbered.
      if (composerDraftRef.current === "") {
        if (sendFailed) {
          setComposerDraft(returnedToComposer ? previousDraft : nextState.composerDraft);
        }
      }
      clearSubmittedAttachmentIds(submittedIds);
    })().catch(() => {
      if (composerDraftRef.current === "") {
        setComposerDraft(previousDraft);
      }
      sentAnnotations?.undo();
      clearSubmittedAttachmentIds(submittedIds);
    });
  };

  const handlePickAttachments = () => {
    if (!api) {
      return;
    }
    void updateSnapshot(setSnapshot, () => api.pickComposerAttachments()).catch(
      (error: unknown) => {
        console.error("[renderer] pickComposerAttachments failed", error);
      },
    );
  };

  const handleRemoveAttachment = (attachmentId: string) => {
    if (!api) {
      return;
    }
    void updateSnapshot(setSnapshot, () => api.removeComposerAttachment(attachmentId)).catch(
      (error: unknown) => {
        console.error("[renderer] removeComposerAttachment failed", error);
      },
    );
  };

  const handleCaptureScreen = () => {
    if (!api) {
      return;
    }
    void updateSnapshot(setSnapshot, () => api.captureScreenAttachment()).catch(
      (error: unknown) => {
        setComposerLimitError(error);
        console.error("[renderer] captureScreenAttachment failed", error);
      },
    );
  };

  const handleCropAttachment = (attachmentId: string, attachment: ComposerImageAttachment) => {
    if (!api) {
      return;
    }
    void updateSnapshot(setSnapshot, async () => {
      // Add first: the original stays visible if the cropped image is rejected by limits.
      await api.addComposerAttachments([attachment]);
      return api.removeComposerAttachment(attachmentId);
    }).catch((error: unknown) => {
      setComposerLimitError(error);
      console.error("[renderer] crop attachment failed", error);
    });
  };

  const handleAnnotateAttachment = (
    attachmentId: string,
    attachment: ComposerImageAttachment,
    summary: string,
  ) => {
    if (!api) {
      return;
    }
    setComposerDraft((current) =>
      current.trim() ? `${current.trimEnd()}\n\n${summary}` : summary,
    );
    composerRef.current?.focus();
    void updateSnapshot(setSnapshot, async () => {
      await api.addComposerAttachments([attachment]);
      return api.removeComposerAttachment(attachmentId);
    }).catch((error: unknown) => {
      setComposerLimitError(error);
      console.error("[renderer] annotate attachment failed", error);
    });
  };

  const handleImagePaste = (
    event: ClipboardEvent<HTMLDivElement>,
    onFiles: (files: File[]) => void,
  ) => {
    const files = extractImageFilesFromClipboardData(event.clipboardData);
    if (files.length === 0) {
      return;
    }
    event.preventDefault();
    onFiles(files);
  };

  const handleAttachmentDrop = (
    event: DragEvent<HTMLDivElement>,
    onFiles: (files: File[]) => void,
  ) => {
    event.preventDefault();
    const files = extractFilesFromDataTransfer(event.dataTransfer);
    if (files.length === 0) {
      return;
    }
    onFiles(files);
  };

  async function addAttachmentsToSessionComposer(files: File[]) {
    if (!api) {
      return;
    }
    const valid = await readComposerAttachmentsFromFiles(
      files,
      snapshot?.composerAttachments ?? [],
    );
    if (valid.length === 0) {
      return;
    }
    void updateSnapshot(setSnapshot, () => api.addComposerAttachments(valid)).catch(
      (error: unknown) => {
        console.error("[renderer] addComposerAttachments failed", error);
      },
    );
  }

  const handleComposerPaste = (event: ClipboardEvent<HTMLDivElement>) => {
    handleImagePaste(event, (files) => {
      void addAttachmentsToSessionComposer(files).catch((error: unknown) => {
        setComposerLimitError(error);
        console.error("[renderer] addAttachmentsToSessionComposer failed", error);
      });
    });
  };

  const handleComposerDrop = (event: DragEvent<HTMLDivElement>) => {
    handleAttachmentDrop(event, (files) => {
      void addAttachmentsToSessionComposer(files).catch((error: unknown) => {
        setComposerLimitError(error);
        console.error("[renderer] addAttachmentsToSessionComposer failed", error);
      });
    });
  };

  function setComposerLimitError(error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    setSnapshot((current) => (current ? { ...current, lastError: message } : current));
  }

  function handlePastedClipboardImage(clipboardImage: ClipboardImageRead) {
    if (!clipboardImage.ok) {
      if (!clipboardImage.message) {
        return;
      }
      if (document.activeElement === newThreadComposerRef.current) {
        onNewThreadComposerError(clipboardImage.message);
        return;
      }
      setComposerLimitError(clipboardImage.message);
      return;
    }
    const activeElement = document.activeElement;
    if (activeElement === composerRef.current) {
      if (!api) {
        return;
      }
      void updateSnapshot(setSnapshot, () =>
        api.addComposerAttachments([clipboardImage.attachment]),
      ).catch((error: unknown) => {
        console.error("[renderer] addComposerAttachments failed", error);
      });
      return;
    }

    if (activeElement === newThreadComposerRef.current) {
      appendNewThreadAttachment(clipboardImage.attachment);
    }
  }

  const handleComposerKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (
      handleClipboardImageShortcut(
        event,
        api?.readClipboardImage,
        (clipboardImage) => {
          if (!api) {
            return;
          }
          void updateSnapshot(setSnapshot, () =>
            api.addComposerAttachments([clipboardImage]),
          ).catch((error: unknown) => {
            console.error("[renderer] addComposerAttachments failed", error);
          });
        },
        setComposerLimitError,
      )
    ) {
      return;
    }

    if (handleMentionKeyDown(event)) {
      return;
    }

    if (handleSlashKeyDown(event)) {
      return;
    }

    if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) {
      return;
    }
    if (event.repeat) {
      event.preventDefault();
      return;
    }
    if (selectedSession?.status === "running") {
      event.preventDefault();
      const hasInput =
        composerDraft.trim().length > 0 ||
        composerAttachments.length > 0 ||
        annotations.list.length > 0;
      // Empty Enter during a run must not become Stop; Stop stays on the button.
      if (hasInput) submitComposerDraft();
      return;
    }

    event.preventDefault();
    if (
      !composerDraft.trim() &&
      composerAttachments.length === 0 &&
      annotations.list.length === 0
    ) {
      return;
    }
    if (requiresModelSelection) {
      return;
    }

    submitComposerDraft();
  };

  return {
    composerAttachments,
    submitComposerDraft,
    stopCurrentRun,
    handlePickAttachments,
    handleRemoveAttachment,
    handleCropAttachment,
    handleCaptureScreen,
    handleAnnotateAttachment,
    handleComposerPaste,
    handleComposerDrop,
    handlePastedClipboardImage,
    handleComposerKeyDown,
  };
}
