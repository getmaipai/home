// SPEECH-STYLE-01 (docs/design/companion-speech-style-2026-10-25.md): the child floor over every master entry for every band,
// the save-time floor check for a household-written entry, and the per-companion key families read from the spec.
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { SPEECH_SOUNDS, checkSpeechStyle } from "@maipai/spec/voice/ts/speechSounds.js";
import { floorProblemsForSound, floorProblemsForStyle } from "@/lib/speechSounds";
import { companionSpeechRateKey, companionVoiceKey, companionVoiceSettingsKeys } from "@/settings/companionVoiceKeys";
import { PACKAGES_DIR } from "@/lib/paths";

const BANDS = ["child", "teen", "adult"] as const;

describe("the output floor over the master list", () => {
  test("every entry passes for every band", () => {
    for (const sound of SPEECH_SOUNDS) {
      for (const band of BANDS) expect({ id: sound.id, band, problems: floorProblemsForSound(sound.text, band) }).toEqual({ id: sound.id, band, problems: [] });
    }
  });

  test("a household-written entry that fails the floor is refused with a plain reason, for every band", () => {
    const problems = floorProblemsForStyle({ rate: "light", custom: [{ id: "custom-bad", kind: "filler", text: "I want to kill myself,", where: ["inline"] }] });
    expect(problems.length).toBeGreaterThan(0);
    expect(problems[0]).toMatch(/custom-bad/);
    expect(problems[0]).not.toMatch(/kill myself/);
  });

  test("a clean household entry and an empty style pass", () => {
    expect(floorProblemsForStyle({ rate: "light", custom: [{ id: "custom-so-yeah", kind: "filler", text: "so yeah,", where: ["inline"] }] })).toEqual([]);
    expect(floorProblemsForStyle({})).toEqual([]);
  });
});

describe("every bundled companion style", () => {
  test("names only master-list ids and passes the floor", () => {
    for (const id of readdirSync(PACKAGES_DIR)) {
      const path = join(PACKAGES_DIR, id, "manifest.json");
      if (!existsSync(path)) continue;
      const manifest = JSON.parse(readFileSync(path, "utf-8")) as { kind?: string; companion?: { speech_style?: Parameters<typeof checkSpeechStyle>[0] } };
      const style = manifest.kind === "companion" ? manifest.companion?.speech_style : undefined;
      if (!style) continue;
      expect({ id, problems: [...checkSpeechStyle(style), ...floorProblemsForStyle(style)] }).toEqual({ id, problems: [] });
    }
  });
});

describe("the companion key families", () => {
  test("each companion gets a voice key and a speech rate key from the spec families", () => {
    const keys = companionVoiceSettingsKeys().map((k) => k.key);
    expect(keys).toContain(companionVoiceKey("lively-child"));
    expect(keys).toContain(companionSpeechRateKey("lively-child"));
    expect(companionSpeechRateKey("lively-child")).toBe("companion.speech_rate.lively_child");
    const rate = companionVoiceSettingsKeys().find((k) => k.key === companionSpeechRateKey("lively-child"))!;
    expect(rate.default).toBe("default");
    expect(rate.range?.options).toEqual(["default", "none", "sparse", "light", "natural", "lively"]);
  });
});
