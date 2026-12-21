import { describe, expect, test } from "bun:test";
import { AI_SETTINGS_KEYS } from "@/settings/aiKeys";
import { ROBOT_ADDRESSED_SETTINGS_KEYS } from "@/settings/robotAddressedKeys";
import { VOICE_SETTINGS_KEYS } from "@/settings/voiceKeys";

// Owner, 2026-12-21: the humanism features are on unless someone turns them off. A rule that words a feature as off
// until an admin turns it on keeps it off; those keys are not listed here.
const all = [...AI_SETTINGS_KEYS, ...ROBOT_ADDRESSED_SETTINGS_KEYS, ...VOICE_SETTINGS_KEYS];
const value = (key: string) => all.find((k) => k.key === key)?.default;

describe("humanism defaults", () => {
  test.each(["voice.duplex", "voice.duplex_partner_gate", "voice.spoken_commitments", "stack.engines.stt.smart_turn", "robot.answer_when_addressed"])("%s is on by default", (key) => {
    expect(value(key)).toBe(true);
  });
  test("the features a rule keeps off stay off", () => {
    expect(value("voice.tone_hints")).toBe(false);
  });
});
