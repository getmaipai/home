import { describe, expect, test } from "bun:test";
import { parseVoiceWaitMs, withVoiceWait } from "@/lib/voiceWait";
import { SENTENCE_END_COMMIT_S } from "@/lib/turnEnd";
import { VOICE_SETTINGS_KEYS } from "@/settings/voiceKeys";

const plain = { sampleRate: 16_000, silenceTimeoutS: 0.75, partialIntervalS: 1.5 };
const smart = { ...plain, silenceTimeoutS: 0.4, endpointing: { endpointer: {}, holdS: 0.8 } };

describe("HOME-12 wait length", () => {
  test("the key is a person select with the four choices and Normal as the default", () => {
    const key = VOICE_SETTINGS_KEYS.find((k) => k.key === "voice.wait_ms")!;
    expect(key.scope).toBe("person");
    expect(key.range?.options).toEqual(["800", "1200", "2500", "4000"]);
    expect(key.default).toBe("1200");
  });
  test("Normal and anything unknown change nothing", () => {
    expect(withVoiceWait(plain, parseVoiceWaitMs("1200"))).toEqual(plain);
    expect(withVoiceWait(smart, parseVoiceWaitMs(undefined))).toEqual(smart);
    expect(parseVoiceWaitMs("999")).toBe(1200);
  });
  test("with the endpointer the hold carries the wait", () => {
    expect(withVoiceWait(smart, 800).endpointing!.holdS).toBeCloseTo(0.4);
    expect(withVoiceWait(smart, 4000).endpointing!.holdS).toBeCloseTo(3.6);
    expect(withVoiceWait(smart, 4000).silenceTimeoutS).toBe(0.4);
  });
  test("the finished-sentence shortcut scales with the wait", () => {
    expect(withVoiceWait(plain, 4000).sentenceCommitS).toBeGreaterThan(SENTENCE_END_COMMIT_S * 3);
    expect(withVoiceWait(plain, 800).sentenceCommitS).toBeLessThan(SENTENCE_END_COMMIT_S);
  });
  test("without the endpointer the silence timeout scales", () => {
    expect(withVoiceWait(plain, 800).silenceTimeoutS).toBeCloseTo(0.5);
    expect(withVoiceWait(plain, 2500).silenceTimeoutS).toBeCloseTo(1.5625);
  });
});
