// COMPANION-PROMPT-01 guard 1: the cached prefix is byte-identical across turns of the same companion, place, robot and age band, and carries no per-turn text.
import { beforeEach, describe, expect, test } from "bun:test";
import { setHouseholdSettingValue } from "@/lib/settings";
import { resetDb } from "./reset-db";
import { PERSONAS } from "@/lib/persona";
import { buildStablePrefix } from "@/lib/turnShared";
import { INTERRUPTED_GUIDANCE, VOICE_OPENER_NOTE } from "@/lib/turnMachine/messages";

beforeEach(() => {
  resetDb();
  setHouseholdSettingValue("chat.companion_prompt", true);
});

const CLAUSES = ["You have a body in this room.", "You can move your body."];
describe("prefix identity (guard 1)", () => {
  test("two builds of the same inputs are byte-identical, for every bundled companion and place", () => {
    for (const persona of PERSONAS) for (const place of ["bot", "voice", "written"] as const) {
      const surface = place === "written" ? "written" : "spoken";
      const a = buildStablePrefix(persona, surface, "", undefined, undefined, { place, bodyClauses: CLAUSES });
      const b = buildStablePrefix(persona, surface, "", undefined, undefined, { place, bodyClauses: [...CLAUSES] });
      expect(a).toBe(b);
    }
  });
  test("no per-turn conditional is in the prefix", () => {
    for (const persona of PERSONAS) for (const place of ["bot", "voice", "written"] as const) {
      const text = buildStablePrefix(persona, place === "written" ? "written" : "spoken", "", undefined, undefined, { place, bodyClauses: CLAUSES });
      for (const turnText of [INTERRUPTED_GUIDANCE, VOICE_OPENER_NOTE]) if (typeof turnText === "string" && turnText.length > 10) expect(text).not.toContain(turnText);
    }
  });
  test("a different robot body gives a different prefix, so it is part of the cache key on purpose", () => {
    const persona = PERSONAS[0]!;
    const a = buildStablePrefix(persona, "spoken", "", undefined, undefined, { place: "bot", bodyClauses: ["You cannot see the room."] });
    const b = buildStablePrefix(persona, "spoken", "", undefined, undefined, { place: "bot", bodyClauses: ["You can see the room."] });
    expect(a).not.toBe(b);
  });
});
