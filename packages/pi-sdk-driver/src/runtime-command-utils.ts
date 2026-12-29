export function normalizeRuntimeCommandName(value: string): string {
  return value.trim().replace(/^\/+/, "");
}

/**
 * The "/skill:<name>" slash-command at the start of the message. Matches the
 * raw input text — the file-attachment preamble is prepended before send and
 * would hide a leading command.
 */
export function matchSkillSlashCommand(text: string): string | undefined {
  return /^\/skill:(\S+)/.exec(text)?.[1];
}

export function skillCommandName(name: string): string {
  return `skill:${normalizeRuntimeCommandName(name)}`;
}

export function skillSlashCommand(name: string): string {
  return `/${skillCommandName(name)}`;
}

/**
 * Canonical skill name for telemetry: the typed /skill:<name> counts only when
 * it resolves to a skill the session actually has (R9 live run: unknown names
 * must not create junk records). Matching is case-insensitive; the known
 * skill's own normalized name wins as the canonical form.
 */
export function matchKnownSkillName(
  raw: string,
  knownSkills: readonly string[],
): string | undefined {
  const typed = normalizeRuntimeCommandName(raw)
    .replace(/^skill:/i, "")
    .toLowerCase();
  if (!typed) return undefined;
  for (const skill of knownSkills) {
    const known = normalizeRuntimeCommandName(skill).toLowerCase();
    if (known && known === typed) return normalizeRuntimeCommandName(skill);
  }
  return undefined;
}
