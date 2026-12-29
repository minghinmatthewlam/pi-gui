import type { ExtensionFactory } from "@earendil-works/pi-coding-agent";
import { repairJsonStringFields } from "./argument-repair.js";
import { isLoopbackModel, isNoEgress } from "./local-only.js";
import { installTurnReference } from "./turn-reference.js";
import {
  ProjectNoteStore,
  renderProjectNote,
  selectProjectNotes,
  type ProjectNote,
} from "./project-notes.js";
import { messageText } from "./session-supervisor-utils.js";
import { toolMayChangeSource } from "./tool-result-freshness.js";

export function projectNotesExtension(
  root: string,
  onApplied?: (sessionId: string, count: number, note: string) => void,
  isEgressBlocked?: () => boolean,
): ExtensionFactory {
  return (pi) => {
    const setReference = installTurnReference(pi);
    const store = new ProjectNoteStore(root);
    pi.on("before_agent_start", async (event, ctx) => {
      if (!ctx.model) return;
      if ((isNoEgress() || isEgressBlocked?.()) && !isLoopbackModel(ctx.model)) return;
      let notes: ProjectNote[];
      try {
        notes = await store.readCurrent();
      } catch (error) {
        ctx.ui.notify(
          `Project notes were not loaded: ${error instanceof Error ? error.message : String(error)}`,
          "warning",
        );
        return;
      }
      const selected = selectProjectNotes(
        notes,
        event.messageType === "user" ? event.prompt : "",
        512,
      );
      const reference = selected.length
        ? `\nProject references matching current source metadata (not proof of truth; recheck before use):\n${selected.map(renderProjectNote).join("\n")}`
        : "";
      if (reference) {
        setReference(reference);
        onApplied?.(ctx.sessionManager.getSessionId(), selected.length, selected[0]?.text ?? "");
        void store
          .recordUsage(
            selected.map((note) => note.id),
            [],
            new Date().toISOString(),
          )
          .catch(() => undefined);
      }
    });
    pi.registerTool({
      name: "project_notes",
      label: "Project notes",
      exposure: "deferred",
      defaultActive: false,
      description:
        'Search project references or save one linked to evidence. A successful call proves its result, not your interpretation. Auto-loaded notes apply only while source metadata matches; explicit search may return stale references—recheck. Save example: {"action":"save","id":"build","text":"npm run build checks this project","tags":["build"],"evidence":"actual-successful-call-id"}.',
      prepareArguments: (args) => repairJsonStringFields(args, ["tags"]) as never,
      parameters: {
        type: "object",
        properties: {
          action: { type: "string", enum: ["search", "save"] },
          query: { type: "string", maxLength: 300 },
          format: { type: "string", enum: ["concise", "detailed"] },
          budget_tokens: { type: "integer", minimum: 64, maximum: 2048 },
          id: { type: "string", pattern: "^[a-zA-Z0-9_-]{1,40}$" },
          text: { type: "string", maxLength: 600 },
          tags: { type: "array", maxItems: 6, items: { type: "string", maxLength: 40 } },
          evidence: {
            type: "string",
            description: "Successful tool call ID, or user for an explicit decision",
          },
        },
      },
      async execute(_id, input, signal, _update, ctx) {
        const params = input as {
          action?: string;
          query?: string;
          format?: string;
          budget_tokens?: number;
          id?: string;
          text?: string;
          tags?: string[];
          evidence?: string;
        };
        if (params.action === "save") {
          const branch = ctx.sessionManager.getBranch();
          const evidence = [...branch]
            .reverse()
            .find(
              (entry) =>
                entry.type === "message" &&
                (params.evidence === "user"
                  ? entry.message.role === "user"
                  : entry.message.role === "toolResult" &&
                    entry.message.toolCallId === params.evidence &&
                    !entry.message.isError),
            );
          if (!evidence || evidence.type !== "message") {
            const recent = branch
              .flatMap((entry) =>
                entry.type === "message" &&
                entry.message.role === "toolResult" &&
                !entry.message.isError &&
                typeof entry.message.toolCallId === "string" &&
                entry.message.toolCallId
                  ? [
                      `${entry.message.toolCallId}${
                        entry.message.toolName ? ` (${entry.message.toolName})` : ""
                      }`,
                    ]
                  : [],
              )
              .slice(-3)
              .reverse();
            throw new Error(
              `Saving requires a successful tool call ID from this branch, or evidence:user for an explicit user decision.${
                recent.length
                  ? ` Recent successful tool calls: ${recent.join("; ")}. Copy one exact ID.`
                  : " Run a verification check and cite its exact call ID."
              }`,
            );
          }
          const message = evidence.message;
          if (
            message.role === "toolResult" &&
            branch
              .slice(branch.indexOf(evidence) + 1)
              .some(
                (entry) =>
                  entry.type === "message" &&
                  entry.message.role === "toolResult" &&
                  toolMayChangeSource(entry.message.toolName, entry.message.details),
              )
          )
            throw new Error(
              "Source may have changed after this evidence. Recheck before saving the note.",
            );
          const note: ProjectNote = {
            id: params.id ?? "",
            text: params.text ?? "",
            tags: params.tags ?? [],
            checkedAt: evidence.timestamp,
            source: {
              kind: message.role === "user" ? "user" : "tool",
              id: message.role === "toolResult" ? message.toolCallId : evidence.id,
              ...(message.role === "toolResult" ? { toolName: message.toolName } : {}),
              excerpt: messageText(message as unknown as Record<string, unknown>)
                .replace(/\s+/g, " ")
                .slice(0, 300),
            },
          };
          await store.put(note, signal);
          return {
            content: [
              {
                type: "text",
                text: `Saved project reference ${note.id}; source evidence does not prove the note's interpretation.`,
              },
            ],
            details: { id: note.id, checkedAt: note.checkedAt, source: note.source },
          };
        }
        if (params.action !== undefined && params.action !== "search")
          throw new Error("action must be search or save.");
        if (params.format !== undefined && !["concise", "detailed"].includes(params.format))
          throw new Error("format must be concise or detailed.");
        const notes = selectProjectNotes(
          await store.read(),
          params.query ?? "",
          params.budget_tokens ?? 512,
          params.format === "detailed",
        );
        return {
          content: [
            {
              type: "text",
              text:
                notes
                  .map((note) =>
                    params.format === "detailed" ? JSON.stringify(note) : renderProjectNote(note),
                  )
                  .join("\n") ||
                "No matching notes fit this budget. Try a more specific query or a larger budget_tokens.",
            },
          ],
          details: { ids: notes.map((note) => note.id) },
        };
      },
    });
  };
}
