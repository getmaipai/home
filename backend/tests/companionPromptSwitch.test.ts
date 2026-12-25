// COMPANION-PROMPT-01: the generated prompt is off until the household turns it on; off means the old prefix, byte for byte.
import { beforeEach, describe, expect, test } from "bun:test";
import { DEFAULT_PERSONA, PERSONAS } from "@/lib/persona";
import { legacyStablePrefixParts } from "@/lib/legacyPromptParts";
import { setHouseholdSettingValue, getHouseholdSettingValue } from "@/lib/settings";
import { buildStablePrefix, stablePrefixParts } from "@/lib/turnShared";
import { resetDb } from "./reset-db";

beforeEach(() => resetDb());

describe("chat.companion_prompt switch", () => {
  test("it is off by default", () => {
    expect(getHouseholdSettingValue("chat.companion_prompt")).toBe(false);
  });
  test("off: every companion on every surface gets the old prefix", () => {
    for (const persona of PERSONAS) for (const surface of ["spoken", "written"] as const) {
      expect(stablePrefixParts(persona, surface)).toEqual(legacyStablePrefixParts(persona, surface));
    }
    expect(buildStablePrefix(DEFAULT_PERSONA, "spoken")).toContain("private, self-hosted AI assistant");
  });
  test("off: a robot's body options change nothing", () => {
    expect(stablePrefixParts(DEFAULT_PERSONA, "spoken", "Pip", { place: "bot", bodyClauses: ["You have a body in this room."] })).toEqual(legacyStablePrefixParts(DEFAULT_PERSONA, "spoken", "Pip"));
  });
  test("on: the generated prefix replaces it", () => {
    setHouseholdSettingValue("chat.companion_prompt", true);
    expect(buildStablePrefix(DEFAULT_PERSONA, "spoken")).not.toContain("self-hosted AI assistant");
  });
});
