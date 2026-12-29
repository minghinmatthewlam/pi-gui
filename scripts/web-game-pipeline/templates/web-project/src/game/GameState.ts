export type GameOutcome = "playing" | "won";

export const DEFAULT_TARGET = 3;

export class GameState {
  readonly target: number;

  #score = 0;
  #outcome: GameOutcome = "playing";

  constructor(target: number = DEFAULT_TARGET) {
    if (!Number.isInteger(target) || target < 1) {
      throw new RangeError("target must be a positive integer");
    }
    this.target = target;
  }

  get score(): number {
    return this.#score;
  }

  get outcome(): GameOutcome {
    return this.#outcome;
  }

  get isComplete(): boolean {
    return this.#outcome === "won";
  }

  collect(): boolean {
    if (this.#outcome !== "playing") return false;
    this.#score += 1;
    if (this.#score >= this.target) this.#outcome = "won";
    return true;
  }

  reset(): void {
    this.#score = 0;
    this.#outcome = "playing";
  }
}
