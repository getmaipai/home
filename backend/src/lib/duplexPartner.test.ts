import { describe, expect, test } from "bun:test";

import {
  BACKGROUND_HITS,
  MATCH,
  decide,
  newState,
  similarity,
  type Heard,
  type PartnerState,
  type Voiceprint,
} from "./duplexPartner";

const P = (seed: number): Voiceprint =>
  // Distinct unit spikes so different seeds stay dissimilar.
  Array.from({ length: 10 }, (_, i) => (i === seed - 1 ? 1 : 0));

describe("similarity", () => {
  test("identical vectors score 1", () => {
    const a: Voiceprint = [3, 4];
    expect(similarity(a, [3, 4])).toBeCloseTo(1);
  });

  test("orthogonal vectors score 0", () => {
    expect(similarity([1, 0], [0, 1])).toBe(0);
  });

  test("different lengths score 0", () => {
    expect(similarity([1, 2], [1, 2, 3])).toBe(0);
  });

  test("empty vectors score 0", () => {
    expect(similarity([], [])).toBe(0);
    expect(similarity([], [1])).toBe(0);
  });
});

describe("newState", () => {
  test("starts empty without a wake print", () => {
    const state = newState(null);
    expect(state.partners).toEqual([]);
    expect(state.background).toEqual([]);
  });

  test("seeds the wake print as a partner", () => {
    const wake: Voiceprint = [1, 0, 1];
    const state = newState(wake);
    expect(state.partners).toEqual([wake]);
  });
});

describe("decide rule order", () => {
  test("rule 1: name in text takes with reason name and records the print", () => {
    const heard: Heard = { text: "hey Marlow, can you help?", sustainedMs: 0, print: P(7) };
    const result = decide(newState(null), heard, "marlow");
    expect(result.action).toBe("take");
    expect(result.reason).toBe("name");
    expect(result.state.partners).toEqual([P(7)]);
  });

  test("rule 1: whole word only, case-insensitive", () => {
    const miss = decide(newState(null), { text: "marlowe was here", sustainedMs: 0, print: null }, "marlow");
    expect(miss.reason).not.toBe("name");
    const hit = decide(newState(null), { text: "Hey MARLOW over here", sustainedMs: 0, print: null }, "marlow");
    expect(hit.reason).toBe("name");
  });

  test("rule 1: take for name removes a matching background entry", () => {
    const print = P(3);
    const start: PartnerState = { partners: [], background: [{ print, hits: 5 }] };
    const result = decide(start, { text: "sage do this", sustainedMs: 0, print }, "sage");
    expect(result.reason).toBe("name");
    expect(result.state.background).toEqual([]);
  });

  test("rule 1 caps partners at 4", () => {
    let state = newState(null);
    for (let i = 1; i <= 5; i++) {
      state = decide(state, { text: `friend ${i}`, sustainedMs: 0, print: P(i) }, "friend").state;
    }
    expect(state.partners.length).toBe(4);
  });

  test("rule 2: print matching a partner takes with reason partner", () => {
    const print = P(9);
    const start = newState(print);
    const result = decide(start, { text: "some words", sustainedMs: 0, print: P(9) }, "nova");
    expect(result.action).toBe("take");
    expect(result.reason).toBe("partner");
  });

  test("rule 2: take for partner removes a matching background entry", () => {
    const print = P(4);
    const start: PartnerState = { partners: [P(4)], background: [{ print: P(4), hits: 3 }] };
    const result = decide(start, { text: "words", sustainedMs: 0, print: P(4) }, "nova");
    expect(result.reason).toBe("partner");
    expect(result.state.background).toEqual([]);
  });

  test("rule 3: background entry with enough hits ignores with reason background", () => {
    const print = P(2);
    const start: PartnerState = { partners: [], background: [{ print, hits: BACKGROUND_HITS }] };
    const result = decide(start, { text: "stop", sustainedMs: 0, print }, "nova");
    expect(result.action).toBe("ignore");
    expect(result.reason).toBe("background");
  });

  test("rule 3: background entry below the hit threshold does not ignore yet", () => {
    const print = P(2);
    const start: PartnerState = { partners: [], background: [{ print, hits: 1 }] };
    const result = decide(start, { text: "wait", sustainedMs: 0, print }, "nova");
    expect(result.reason).toBe("stop");
  });

  test("rule 4: stop-word-only text takes with reason stop", () => {
    const state = newState(null);
    for (const text of ["stop", "Wait.", "hold on", "quiet", "enough", "pause"]) {
      const result = decide(state, { text, sustainedMs: 0, print: null }, "nova");
      expect(result.action).toBe("take");
      expect(result.reason).toBe("stop");
    }
  });

  test("rule 4: mixed text is not stop-word-only", () => {
    const result = decide(newState(null), { text: "wait please hurry up", sustainedMs: 0, print: null }, "nova");
    expect(result.reason).toBe("short");
  });

  test("rule 5: long speech takes with reason sustained", () => {
    const result = decide(newState(null), { text: "tell me about the trip", sustainedMs: 1200, print: null }, "nova");
    expect(result.action).toBe("take");
    expect(result.reason).toBe("sustained");
  });

  test("rule 6: short speech ignores and records the print in background", () => {
    const print = P(5);
    const first = decide(newState(null), { text: "mm hmm", sustainedMs: 100, print }, "nova");
    expect(first.action).toBe("ignore");
    expect(first.reason).toBe("short");
    expect(first.state.background).toEqual([{ print, hits: 0 }]);

    const second = decide(first.state, { text: "yeah", sustainedMs: 100, print }, "nova");
    expect(second.state.background).toEqual([{ print, hits: 1 }]);
  });

  test("rule 6: background caps at 8 entries", () => {
    let state = newState(null);
    for (let i = 1; i <= 10; i++) {
      state = decide(state, { text: "uh huh", sustainedMs: 50, print: P(i) }, "nova").state;
    }
    expect(state.background.length).toBe(8);
  });

  test("null print never matches anything", () => {
    const state: PartnerState = { partners: [[1, 0]], background: [{ print: [1, 0], hits: 5 }] };
    const result = decide(state, { text: "hello there", sustainedMs: 10, print: null }, "nova");
    expect(result.action).toBe("ignore");
    expect(result.reason).toBe("short");
  });

  test("MATCH constant is exported as 0.6", () => {
    expect(MATCH).toBe(0.6);
  });

  test("decide returns new state without mutating the input", () => {
    const print = P(6);
    const start: PartnerState = { partners: [], background: [] };
    const snapshot = JSON.parse(JSON.stringify(start));
    const result = decide(start, { text: "friend time", sustainedMs: 0, print }, "friend");
    expect(start).toEqual(snapshot);
    expect(result.state).not.toBe(start);
    expect(result.state.partners).toEqual([print]);
  });
});