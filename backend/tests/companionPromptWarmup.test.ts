// COMPANION-PROMPT-01: the hub warm-up primes the engine with exactly what a real turn sends, built by the same generator.
import { beforeEach, describe, expect, test } from "bun:test";
import { setHouseholdSettingValue } from "@/lib/settings";
import { resetDb } from "./reset-db";
import { DEFAULT_PERSONA } from "@/lib/persona";
import { composeCompanionPrompt } from "@/lib/companionPrompt";
import { turnWarmupPrompt } from "@/lib/turnMachine/warmup";

beforeEach(() => {
  resetDb();
  setHouseholdSettingValue("chat.companion_prompt", true);
});

describe("warm-up uses the generator", () => {
  test("the spoken warm-up system text is the generated voice prompt of the default companion, joined with single spaces", async () => {
    const expected = composeCompanionPrompt({ persona: DEFAULT_PERSONA, place: "voice" }).map((p) => p.text).join(" ");
    expect((await turnWarmupPrompt("spoken")).system).toBe(expected);
  });
  test("the written warm-up is the generated written prompt", async () => {
    const expected = composeCompanionPrompt({ persona: DEFAULT_PERSONA, place: "written" }).map((p) => p.text).join(" ");
    expect((await turnWarmupPrompt("written")).system).toBe(expected);
  });
});
