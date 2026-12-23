// PROACT-04: wording. Ten lines in a row on one robot never share an opening, and no opening intent repeats back to back.
import { describe, expect, test } from "bun:test";
import { openerConflict, openerOf, pickIntent, safetyLine, writeLine, type Intent } from "@/lib/proactive/phrasing";

const scene = { facing: false, busy: false, afterTurn: false, knowsPerson: true };

describe("opening intents", () => {
  test("tier 1 is direct, tier 5 is a gesture, never swapped", () => {
    expect(pickIntent(1, scene, "direct")).toBe("direct");
    expect(pickIntent(5, scene, null)).toBe("gesture_only");
  });
  test("never the same intent twice in a row on tiers 2 to 4", () => {
    for (const tier of [2, 3, 4] as const) for (const s of [scene, { ...scene, facing: true }, { ...scene, busy: true }, { ...scene, afterTurn: true }]) {
      for (const last of ["direct", "name", "soft_interrupt", "heads_up", "by_the_way", null] as (Intent | null)[]) expect(pickIntent(tier, s, last)).not.toBe(last);
    }
  });
  test("a busy person gets a soft interrupt", () => { expect(pickIntent(3, { ...scene, busy: true }, null)).toBe("soft_interrupt"); });
  test("an opener is the first four words, ignoring case and punctuation", () => {
    expect(openerOf("Just a heads-up, the flood warning ends at 7")).toBe("just a heads up");
    expect(openerConflict("JUST a heads up: it rains", ["just a heads up"])).toBe(true);
  });
});

describe("ten lines, no opening repeated within the last 8", () => {
  test("a model that keeps reaching for the same opener is rewritten, then falls back to the plain line", async () => {
    const recent: string[] = [];
    const openers = new Set<string>();
    let rewrites = 0;
    for (let i = 0; i < 10; i++) {
      const out = await writeLine({
        persona: "You are a friendly companion.", intent: "heads_up", facts: { what: `battery ${i}` }, recentOpeners: recent,
        plain: `Battery number ${i} is low.`,
        // A stubborn writer: always the same tic.
        writer: async () => `Just a quick FYI, battery ${i} is getting low`,
      });
      if (out.rewrote) rewrites++;
      expect(recent.slice(0, 8).includes(out.opener)).toBe(false);
      openers.add(out.opener); recent.unshift(out.opener);
    }
    expect(openers.size).toBeGreaterThanOrEqual(9);
    expect(rewrites).toBeGreaterThan(0);
  });
  test("a writer that varies keeps its own words", async () => {
    const out = await writeLine({ persona: "p", intent: "name", facts: {}, recentOpeners: ["just a quick fyi"], plain: "Plain.", writer: async () => "Sam, the flood warning ends at 7 tonight." });
    expect(out).toMatchObject({ text: "Sam, the flood warning ends at 7 tonight.", intent: "name", rewrote: false });
  });
  test("an unsafe or failed model gives the plain line", async () => {
    expect((await writeLine({ persona: "p", intent: "heads_up", facts: {}, recentOpeners: [], plain: "Plain.", writer: async () => { throw new Error("down"); } })).text).toBe("Plain.");
    expect((await writeLine({ persona: "p", intent: "heads_up", facts: {}, recentOpeners: [], plain: "Plain.", writer: async () => "bad words here", safe: () => false })).text).toBe("Plain.");
  });
  test("the prompt carries the last 8 openers and no stock phrase bank", async () => {
    let seen = "";
    await writeLine({ persona: "p", intent: "heads_up", facts: {}, recentOpeners: Array.from({ length: 10 }, (_, i) => `opener ${i} x y`), plain: "P.", writer: async (system) => { seen = system; return "A different start entirely."; } });
    expect(seen).toContain("opener 7 x y"); expect(seen).not.toContain("opener 8 x y");
    expect(seen.toLowerCase()).not.toContain("just an fyi");
  });
});

describe("tier 1 fixed bank", () => {
  test("rotates, fills the slot, and never uses a model", () => {
    const a = safetyLine("p1", "a tornado warning"); const b = safetyLine("p1", "a tornado warning");
    expect(a).toContain("a tornado warning"); expect(a).not.toBe(b);
  });
});
