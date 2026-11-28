import { describe, expect, test } from "bun:test";
import { createHearState, decideSoundEvent } from "@/lib/hear";

describe("hear core", () => {
  test("requires two consecutive windows and debounces by class and device", () => {
    let state = createHearState();
    const w = [{ class: "doorbell", score: 0.9 }];
    let result = decideSoundEvent(w, state, 1_000, "dev-1");
    expect(result.event).toBeNull(); state = result.state;
    result = decideSoundEvent(w, state, 2_000, "dev-1");
    expect(result.event).toEqual({ class: "doorbell", tier: "N" }); state = result.state;
    result = decideSoundEvent(w, state, 3_000, "dev-1");
    expect(result.event).toBeNull(); state = result.state;
    result = decideSoundEvent(w, state, 63_000, "dev-1");
    expect(result.event).toEqual({ class: "doorbell", tier: "N" });
  });
  test("emergency classes debounce at ten seconds", () => {
    let state = createHearState(); const w = [{ class: "smoke_alarm", score: 0.8 }];
    let r = decideSoundEvent(w, state, 1, "d"); state = r.state;
    r = decideSoundEvent(w, state, 2, "d"); expect(r.event?.tier).toBe("E"); state = r.state;
    r = decideSoundEvent(w, state, 10_001, "d"); expect(r.event).toBeNull(); state = r.state;
    r = decideSoundEvent(w, state, 10_002, "d"); expect(r.event?.tier).toBe("E");
  });
  test("uses per-tier debounce, drops unknown classes and expires state", () => {
    let state = createHearState();
    for (const cls of ["smoke_alarm", "siren", "glass_breaking", "not_real"]) {
      let r = decideSoundEvent([{ class: cls, score: 1 }], state, 100, "d"); state = r.state;
      r = decideSoundEvent([{ class: cls, score: 1 }], state, 200, "d"); state = r.state;
      if (cls === "not_real") expect(r.event).toBeNull();
    }
    expect(Object.keys(state).length).toBeGreaterThan(0);
    const r = decideSoundEvent([], state, 601_000, "d");
    expect(Object.keys(r.state)).toHaveLength(0);
  });
  test("has no imports from turn, tools, memory or safety code", async () => {
    const { readFileSync } = await import("node:fs");
    const source = readFileSync(new URL("../src/lib/hear.ts", import.meta.url), "utf8");
    expect(source).not.toMatch(/from\s+["'][^"']*(turnMachine|tools|memory|safetyAlarm|conversationHistory)[^"']*["']/i);
  });
});
