// Talk timing, step 2: what the robot saw while a line was spoken, added up on the hub. The robot sends facts (where the voice came
// from, where a face is, whether it has looked toward the voice); every threshold lives here. No picture, no name, no recognition.
import { describe, expect, test } from "bun:test";
import { sourceEvidenceSchema, sourceGateVerdict } from "@/lib/peopleGate";
import { EMPTY_LOOKS_FOR_LOUDSPEAKER, makeEmptyDirections, summarizeEvidence } from "@/lib/robotSourceEvidence";
import { evidenceSamples } from "./fixtures/robotAddressedScript";

describe("source evidence on the duplex path", () => {
  test("the v1 shape takes the two added fields and a face with no width, and still refuses unknown fields", () => {
    const [sample] = evidenceSamples("face", 1);
    expect(sourceEvidenceSchema.safeParse(sample).success).toBe(true);
    expect(sourceEvidenceSchema.safeParse({ ...(sample as object), name: "nobody" }).success).toBe(false);
    // The older gate (HP1) still needs a face wide enough to trust: a face with no width never passes it.
    expect(sourceGateVerdict(sample).pass).toBe(false);
    expect(sourceGateVerdict({ v: 1, t_ns: 1, speech: true, voice_bearing_deg: 30, align_ms: 20, faces: [{ bearing_deg: 33, width_px: 80, age_ms: 100 }] }).pass).toBe(true);
  });

  test("a face at the voice in two samples is a face at the voice; one sample is a flicker", () => {
    expect(summarizeEvidence(evidenceSamples("face"))).toEqual({ samples: 3, faceAtVoice: true, looked: true, noFaceAtVoice: false, faceElsewhere: false });
    expect(summarizeEvidence(evidenceSamples("face", 1)).faceAtVoice).toBe(false);
  });

  test("v2 carries the strongest beam and raw level spread while v1 omits both", () => {
    const v2 = summarizeEvidence([{ v: 2, t_ns: 1, speech: true, voice_bearing_deg: 4, align_ms: 1, looked: true, faces: [], beams: [{ bearing_deg: 4, speech_energy: 0.2, kind: "free" }, { bearing_deg: 9, speech_energy: 0.8, kind: "focused" }], mic_levels_dbfs: [-20, -38], bearing_spread_deg: 5, level_delta_db: 18 }]);
    expect(v2).toMatchObject({ strongestBeam: { bearing_deg: 9, speech_energy: 0.8 }, micLevelSpreadDb: 18 });
    const v1 = summarizeEvidence([{ v: 1, t_ns: 1, speech: true, voice_bearing_deg: 4, align_ms: 1, looked: true, faces: [] }]);
    expect(v1).not.toHaveProperty("strongestBeam");
    expect(v1).not.toHaveProperty("micLevelSpreadDb");
  });

  test("no face counts as known only when the robot looked toward the voice", () => {
    expect(summarizeEvidence(evidenceSamples("empty"))).toEqual({ samples: 3, faceAtVoice: false, looked: true, noFaceAtVoice: true, faceElsewhere: false });
    expect(summarizeEvidence(evidenceSamples("empty", 1)).noFaceAtVoice).toBe(false);
    expect(summarizeEvidence(evidenceSamples("unseen"))).toEqual({ samples: 3, faceAtVoice: false, looked: false, noFaceAtVoice: false, faceElsewhere: false });
  });

  test("a person elsewhere in view is neither a face at the voice nor an empty direction", () => {
    expect(summarizeEvidence(evidenceSamples("elsewhere"))).toEqual({ samples: 3, faceAtVoice: false, looked: false, noFaceAtVoice: false, faceElsewhere: true });
  });

  test("bad, stale, misaligned and non-speech samples are not counted", () => {
    const good = evidenceSamples("face") as Array<Record<string, unknown>>;
    expect(summarizeEvidence([])).toEqual({ samples: 0, faceAtVoice: false, looked: false, noFaceAtVoice: false, faceElsewhere: false });
    expect(summarizeEvidence([null, "x", { v: 2 }]).samples).toBe(0);
    expect(summarizeEvidence(good.map((s) => ({ ...s, speech: false }))).samples).toBe(0);
    expect(summarizeEvidence(good.map((s) => ({ ...s, voice_bearing_deg: null }))).faceAtVoice).toBe(false);
    expect(summarizeEvidence(good.map((s) => ({ ...s, align_ms: 900 }))).faceAtVoice).toBe(false);
    expect(summarizeEvidence(good.map((s) => ({ ...s, faces: [{ bearing_deg: 33, age_ms: 5000 }] }))).faceAtVoice).toBe(false);
    // A face 25 degrees off the voice is somewhere else.
    const off = summarizeEvidence(good.map((s) => ({ ...s, faces: [{ bearing_deg: 55, age_ms: 100 }] })));
    expect(off.faceAtVoice).toBe(false);
    expect(off.faceElsewhere).toBe(true);
    expect(off.noFaceAtVoice).toBe(true);
  });

  test("a direction found empty more than once is a suspected loudspeaker, until a face is seen there", () => {
    expect(EMPTY_LOOKS_FOR_LOUDSPEAKER).toBe(2);
    const empty = makeEmptyDirections();
    const none = summarizeEvidence(evidenceSamples("empty"));
    empty.note(4.0, none);
    expect(empty.suspected(4.0)).toBe(false);
    empty.note(4.1, none);
    expect(empty.suspected(4.0)).toBe(true);
    expect(empty.suspected(1.0)).toBe(false);
    expect(empty.suspected(undefined)).toBe(false);
    // Not looked: unknown, never counted against.
    empty.note(1.0, summarizeEvidence(evidenceSamples("unseen")));
    empty.note(1.0, summarizeEvidence(evidenceSamples("elsewhere")));
    empty.note(1.0, summarizeEvidence(evidenceSamples("unseen")));
    expect(empty.suspected(1.0)).toBe(false);
    // The circle wraps: 6.2 and 0.05 are the same place.
    empty.note(6.2, none); empty.note(0.05, none);
    expect(empty.suspected(6.25)).toBe(true);
    empty.note(4.05, summarizeEvidence(evidenceSamples("face")));
    expect(empty.suspected(4.0)).toBe(false);
  });
});

// The robot stamps each sample with the time since 1970 in nanoseconds (time.time_ns()), about 1.8e18 in 2027. Every earlier test here
// used t_ns: 1, so nothing noticed that the reader rejected a real robot's samples: it counted none and no gate ever saw a face.
describe("a sample stamped with the robot's real clock is read", () => {
  const real = { v: 1, t_ns: 1798857060784757000, speech: true, voice_bearing_deg: 0, align_ms: 0, faces: [{ bearing_deg: -1.3, age_ms: 0 }], head_yaw_deg: 0, looked: true };
  test("a face at the voice is counted, first and second shape", () => {
    expect(summarizeEvidence([real, real])).toMatchObject({ samples: 2, faceAtVoice: true });
    expect(summarizeEvidence([{ ...real, v: 2 }, { ...real, v: 2 }]).samples).toBe(2);
  });
  test("a stamp that is not a whole number, or is negative, is still refused", () => {
    expect(summarizeEvidence([{ ...real, t_ns: 1.5 }]).samples).toBe(0);
    expect(summarizeEvidence([{ ...real, t_ns: -1 }]).samples).toBe(0);
  });
});
