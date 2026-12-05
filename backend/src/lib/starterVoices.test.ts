import { describe, expect, test } from "bun:test";
import { STARTER_VOICES_PACK, childMayHearVoice, isPlayableVoiceSource, isStarterVoice } from "@/lib/starterVoices";
import { playableVoices } from "@/lib/voiceList";
import { StackVoiceSchema } from "@/lib/stack/types";

const row = (over: Record<string, unknown>) => ({ id: "starter-warm", name: "Warm and calm", description: "British accent, lower", language: "en", country: "GB", gender: "female", source: "starter", engine: "chatterbox-turbo", onDisk: true, licence: "CC0-1.0", revision: "1", ...over });

describe("starter voices (VOICES-02)", () => {
  test("the pack id is starter-voices", () => { expect(STARTER_VOICES_PACK).toBe("starter-voices"); });
  test("the Stack's starter source survives parsing instead of becoming unknown", () => {
    expect(StackVoiceSchema.parse(row({})).source).toBe("starter");
  });
  test("starter voices are playable, community and unknown are not", () => {
    expect(isPlayableVoiceSource("starter")).toBe(true);
    expect(isPlayableVoiceSource("preset")).toBe(true);
    expect(isPlayableVoiceSource("community")).toBe(false);
    const rows = [StackVoiceSchema.parse(row({})), StackVoiceSchema.parse(row({ id: "c", source: "community" }))];
    expect(playableVoices(rows).map((v) => v.id)).toEqual(["starter-warm"]);
  });
  test("a child hears presets and starter voices marked for everyone, never an adult-only or clip voice", () => {
    expect(childMayHearVoice(StackVoiceSchema.parse(row({ audience: "all" })))).toBe(true);
    expect(childMayHearVoice(StackVoiceSchema.parse(row({})))).toBe(true);
    expect(childMayHearVoice(StackVoiceSchema.parse(row({ audience: "adult" })))).toBe(false);
    expect(childMayHearVoice(StackVoiceSchema.parse(row({ source: "cloned" })))).toBe(false);
    expect(childMayHearVoice(StackVoiceSchema.parse(row({ source: "preset" })))).toBe(true);
  });
  test("isStarterVoice", () => { expect(isStarterVoice({ source: "starter" })).toBe(true); expect(isStarterVoice({ source: "preset" })).toBe(false); });
});
