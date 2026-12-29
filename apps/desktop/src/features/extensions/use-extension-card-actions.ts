import { useCallback, useRef, type RefObject } from "react";
import type { ExtensionAction, SessionRef } from "@pi-gui/session-driver";
import type { PiDesktopApi } from "../../../contracts/ipc";
import type { RunExtensionAction } from "../conversation/extension-card";
import type { WorkspaceFileLine } from "../conversation/workspace-file-line";

/**
 * Sends a card button's action to main, which checks and runs it, then applies what main
 * hands back: open the checked file, or add text to the composer. Failures show as a toast
 * from main. A result that arrives after the user switched threads is dropped.
 */
export function useExtensionCardActions({
  api,
  target,
  openWorkspaceFileLine,
  composerDraftRef,
  setComposerDraft,
  focusComposer,
  onMessageSent,
}: {
  readonly api: PiDesktopApi | undefined;
  readonly target: SessionRef | null;
  readonly openWorkspaceFileLine: (target: WorkspaceFileLine) => void;
  readonly composerDraftRef: RefObject<string>;
  readonly setComposerDraft: (draft: string) => void;
  readonly focusComposer: () => void;
  /** Called once a card's answer was accepted for sending, so the chat can follow it. */
  readonly onMessageSent?: () => void;
}): RunExtensionAction {
  const targetRef = useRef(target);
  targetRef.current = target;
  // App's helper changes identity every render; a ref keeps the returned callback stable.
  const focusComposerRef = useRef(focusComposer);
  focusComposerRef.current = focusComposer;
  const onMessageSentRef = useRef(onMessageSent);
  onMessageSentRef.current = onMessageSent;
  return useCallback(
    (action: ExtensionAction) => {
      const clickedTarget = targetRef.current;
      if (!api || !clickedTarget) return;
      void api
        .runExtensionAction({ target: clickedTarget, action })
        .then((effect) => {
          if (!effect || targetRef.current !== clickedTarget) return;
          if (effect.kind === "openFile") {
            const line = effect.line ?? 1;
            openWorkspaceFileLine({ path: effect.path, line, endLine: line });
            return;
          }
          if (effect.kind === "send") {
            // The message is accepted; move the transcript to the end so the user sees it.
            onMessageSentRef.current?.();
            void api.submitComposer(effect.text).catch((error: unknown) => {
              console.error("[renderer] card send failed", error);
            });
            return;
          }
          const draft = composerDraftRef.current ?? "";
          setComposerDraft(
            draft.trim() ? `${draft.replace(/\s+$/, "")}\n${effect.text}` : effect.text,
          );
          focusComposerRef.current();
        })
        .catch((error: unknown) => {
          console.error("[renderer] extension card action failed", error);
        });
    },
    [api, openWorkspaceFileLine, composerDraftRef, setComposerDraft],
  );
}
