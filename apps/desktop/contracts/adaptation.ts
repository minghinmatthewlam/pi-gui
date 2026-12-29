/**
 * Settings → Adaptation: whether the agent may learn from repeated mistakes, and what it has
 * learned for one workspace. The facts themselves live in the project notes store; this is the
 * read-only projection the settings page needs.
 */

export interface AdaptationNote {
  readonly id: string;
  readonly text: string;
  readonly tags: readonly string[];
  /** Which learned mechanism produced this note. */
  readonly kind: "lesson" | "recipe";
  /** ISO timestamp of the successful call the fact is anchored to. */
  readonly checkedAt: string;
  readonly toolName?: string;
  /** Injections and runs that reused the note's working command. */
  readonly usage?: {
    readonly applied: number;
    readonly helped: number;
    readonly lastAppliedAt?: string;
  };
}

export interface AdaptationStats {
  readonly count: number;
  readonly applied: number;
  readonly helped: number;
}

export interface AdaptationSnapshot {
  readonly enabled: boolean;
  /** Automatic project-memory injection is off for non-loopback models. */
  readonly noEgress: boolean;
  /** Learned lessons and recipes for this workspace, newest first (bounded). */
  readonly notes: readonly AdaptationNote[];
  readonly stats: {
    readonly lessons: AdaptationStats;
    readonly recipes: AdaptationStats;
  };
}
