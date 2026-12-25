// COMPANION-PROMPT-01 guard 3: assistant-speak never reaches the generated prefix of any bundled companion.
import { beforeEach, describe, expect, test } from "bun:test";
import { setHouseholdSettingValue } from "@/lib/settings";
import { resetDb } from "./reset-db";
import { PERSONAS } from "@/lib/persona";
import { buildStablePrefix } from "@/lib/turnShared";

beforeEach(() => {
  resetDb();
  setHouseholdSettingValue("chat.companion_prompt", true);
});

const BANNED = ["AI assistant", "language model", "How can I help", "Great question", "I understand", "feel free", "Is there anything else", "I'm here to help", "Certainly", "self-hosted"];
describe("banned phrasing (guard 3)", () => {
  test("no bundled companion's prefix holds an assistant-speak phrase, on any place", () => {
    for (const persona of PERSONAS) for (const place of ["bot", "voice", "written"] as const) {
      const text = buildStablePrefix(persona, place === "written" ? "written" : "spoken", "", undefined, undefined, { place, bodyClauses: ["You have a body in this room."] }).toLowerCase();
      for (const phrase of BANNED) expect(text, `${persona.id} ${place} holds "${phrase}"`).not.toContain(phrase.toLowerCase());
    }
  });
});
