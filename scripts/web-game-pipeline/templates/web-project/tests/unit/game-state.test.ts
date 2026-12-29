import { describe, expect, it } from "vitest";
import { clampDelta } from "../../src/game/GameLoop";
import { GameState } from "../../src/game/GameState";

describe("GameState", () => {
  it("starts playing at zero", () => {
    const state = new GameState(3);
    expect(state.target).toBe(3);
    expect(state.score).toBe(0);
    expect(state.outcome).toBe("playing");
    expect(state.isComplete).toBe(false);
  });

  it("reaches won at target and stops accepting collect", () => {
    const state = new GameState(2);
    expect(state.collect()).toBe(true);
    expect(state.outcome).toBe("playing");
    expect(state.collect()).toBe(true);
    expect(state.outcome).toBe("won");
    expect(state.collect()).toBe(false);
    expect(state.score).toBe(2);
  });

  it("reset restores initial state", () => {
    const state = new GameState(1);
    state.collect();
    state.reset();
    expect(state.score).toBe(0);
    expect(state.outcome).toBe("playing");
  });

  it("rejects non-positive or fractional targets", () => {
    expect(() => new GameState(0)).toThrow(RangeError);
    expect(() => new GameState(1.5)).toThrow(RangeError);
  });
});

describe("clampDelta", () => {
  it("clamps long frames and rejects invalid deltas", () => {
    expect(clampDelta(0.016)).toBe(0.016);
    expect(clampDelta(1.2)).toBe(0.05);
    expect(clampDelta(-1)).toBe(0);
    expect(clampDelta(Number.NaN)).toBe(0);
    expect(clampDelta(0.03, 0.02)).toBe(0.02);
  });
});
