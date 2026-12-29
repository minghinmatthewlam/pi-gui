import type { ExtensionFactory } from "@earendil-works/pi-coding-agent";
import type { SessionRef, WorkspaceRef } from "@pi-gui/session-driver";

export const RESPONSE_TIMING_ENTRY = "pi-gui.response-timing";

/** Pi publishes message_end before append; turn_end supplies the persisted identity. */
export function createTranscriptIdentityExtension(options: {
  readonly workspace: WorkspaceRef;
  readonly onPersisted: (sessionRef: SessionRef, sourceMessageId: string) => number | undefined;
}): ExtensionFactory {
  return (pi) => {
    pi.on("turn_end", (event, context) => {
      const firstChunkMs = options.onPersisted(
        {
          workspaceId: options.workspace.workspaceId,
          sessionId: context.sessionManager.getSessionId(),
        },
        event.messageEntryId,
      );
      if (firstChunkMs !== undefined) {
        pi.appendEntry(RESPONSE_TIMING_ENTRY, { messageId: event.messageEntryId, firstChunkMs });
      }
    });
  };
}
