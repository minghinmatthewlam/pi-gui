/** Only two known, different snapshots establish progress. Unknown effects still invalidate checks. */
export function workspaceChangeState(before: string | undefined, after: string | undefined) {
  return before === undefined || after === undefined
    ? "unknown"
    : before === after
      ? "unchanged"
      : "changed";
}

export function toolConfirmedSourceChange(details: unknown): boolean {
  if (!details || typeof details !== "object" || !("piGuiWorkspace" in details)) return false;
  const workspace = details.piGuiWorkspace;
  return !!(
    workspace &&
    typeof workspace === "object" &&
    "changeState" in workspace &&
    workspace.changeState === "changed" &&
    "changed" in workspace &&
    workspace.changed === true
  );
}

/** Treat unknown effects conservatively; an error can follow a partial write. */
export function toolMayChangeSource(toolName: string, details: unknown): boolean {
  if (
    [
      "read",
      "grep",
      "find",
      "ls",
      "project_pointers",
      "task_checklist",
      "project_notes",
      "tool_search",
      "transcript_output",
      "analyze_image",
      "build_state",
      "ask_user",
      "goal_status",
      "session_handoff",
      "delegate_research",
      "project_docs",
    ].includes(toolName)
  )
    return false;
  const record =
    details && typeof details === "object" ? (details as Record<string, unknown>) : undefined;
  const verification = record?.verification as { check?: unknown } | undefined;
  if (toolName === "computer_use") {
    const computerUse = record?.computerUse as { mutated?: unknown } | undefined;
    return computerUse?.mutated !== false;
  }
  if (toolName === "project_verify" && verification?.check === "files") return false;
  const workspace = record?.piGuiWorkspace as { changed?: unknown } | undefined;
  return workspace?.changed !== false;
}
