import { describe, expect, test } from "bun:test";

import { type Action, initialState, step, type Evidence } from "./duplexPolicy";

const TICK = 0.032;

/** Replay a synthetic timeline of level readings at 32 ms spacing. */
function trace(
  duration: number,
  options: { voicedUntil?: number; boundaryEvery?: number; words?: string[] } = {},
): Action[] {
  const { voicedUntil, boundaryEvery = 0.2, words } = options;
  let state = initialState();
  const rows: Action[] = [];
  for (let i = 0; i < Math.round(duration / TICK); i += 1) {
    const t = (i + 1) * TICK;
    const voiced = voicedUntil === undefined || t <= voicedUntil;
    const boundary = Math.floor(t / boundaryEvery) !== Math.floor((t - TICK) / boundaryEvery);
    const evidence: Evidence = { t, voiced, levelDb: -25, boundary, stop: false };
    if (words) evidence.words = words;
    const next = step(state, evidence);
    state = next[0];
    rows.push(next[1]);
  }
  return rows;
}

describe("duplex policy", () => {
  test("a short syllable leaves playback untouched", () => {
    const rows = trace(1.5, { voicedUntil: 0.24 });
    for (const action of rows) {
      expect(action.pace).toBe(1);
      expect(action.gain).toBe(1);
      expect(action.event).toBe("play");
    }
  });

  test("persistence slows delivery and yields once at a boundary", () => {
    const rows = trace(1.1);
    expect(rows.some((action) => action.pace >= 0.91 && action.pace < 0.99)).toBe(true);
    const cuts = rows.filter((action) => action.event === "trail");
    expect(cuts.length).toBe(1);
    expect(cuts[0]!.t).toBeLessThanOrEqual(0.9);
    expect(rows.every((action) => action.gain === 1)).toBe(true);
  });

  test("backing off revokes the cut and eases pace back", () => {
    const rows = trace(1.8, { voicedUntil: 0.72, boundaryEvery: 1.0 });
    expect(rows.some((action) => action.pending)).toBe(true);
    expect(rows.some((action) => action.event === "trail")).toBe(false);
    expect(rows[rows.length - 1]!.pace).toBeCloseTo(1, 2);
  });

  test("a phrase resumes while a long sentence drops", () => {
    expect(trace(2.5, { voicedUntil: 1.0 }).some((action) => action.event === "resume")).toBe(true);
    const events = trace(5, { voicedUntil: 3.0 }).map((action) => action.event);
    expect(events).toContain("drop");
    expect(events).not.toContain("resume");
  });

  test("a stop word is immediate and terminal", () => {
    const first = step(initialState(), { t: TICK, voiced: false, levelDb: -60, boundary: false, stop: true });
    expect(first[1].event).toBe("stop");
    const second = step(first[0], { t: 2 * TICK, voiced: false, levelDb: -60, boundary: false, stop: false });
    expect(second[1].event).toBe("hold");
  });

  test("time must advance", () => {
    expect(() => step({ ...initialState(), t: 1 }, { t: 0.5, voiced: false, levelDb: -60, boundary: false, stop: false })).toThrow(
      /Trace time is invalid/,
    );
  });

  test("level trend changes the continuous response", () => {
    const states = [initialState(), initialState()];
    let actions: Action[] = [];
    for (let i = 0; i < 16; i += 1) {
      actions = [];
      for (let k = 0; k < 2; k += 1) {
        const next = step(states[k]!, {
          t: (i + 1) * TICK,
          voiced: true,
          levelDb: -40 + i * k,
          boundary: false,
          stop: false,
        });
        states[k] = next[0];
        actions.push(next[1]);
      }
    }
    expect(actions[1]!.pace).toBeLessThan(actions[0]!.pace);
  });

  test("backchannel words alone do not raise pressure", () => {
    const filler = trace(1.1, { words: ["mm-hm"] });
    const speech = trace(1.1, { words: ["because", "the", "kitchen"] });
    expect(filler.some((action) => action.pending)).toBe(false);
    expect(filler.every((action) => action.event === "play")).toBe(true);
    expect(speech.some((action) => action.pending)).toBe(true);
    expect(speech.some((action) => action.event === "trail")).toBe(true);
  });

  test("mixed words still count as speech", () => {
    const rows = trace(1.1, { words: ["yeah", "so", "we", "left"] });
    expect(rows.some((action) => action.pending)).toBe(true);
  });

  test("gain stays at one in every event", () => {
    const rows = [...trace(2.5, { voicedUntil: 1.0 }), ...trace(5, { voicedUntil: 3.0 })];
    expect(rows.every((action) => action.gain === 1)).toBe(true);
  });
});