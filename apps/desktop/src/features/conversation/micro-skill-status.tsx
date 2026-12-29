import type { MicroSkillStatus } from "@pi-gui/session-driver";

/** Shared label key for a micro-skill phase shown inside the model activity status line. */
export function microSkillLabelKey(phase: MicroSkillStatus["phase"]) {
  if (phase === "recording") return "microSkill.recording" as const;
  if (phase === "helped") return "microSkill.helped" as const;
  return "microSkill.applying" as const;
}
