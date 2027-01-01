/** Recorded-shape synthetic evidence for speech-source-only and person-beside-source turns. No audio or household data. */
export const PERSON_BESIDE_SOURCE = [
  { v: 1, t_ns: 1_000_000_000, speech: true, voice_bearing_deg: 45, align_ms: 20, faces: [] },
  { v: 1, t_ns: 2_000_000_000, speech: true, voice_bearing_deg: 45, align_ms: 20, faces: [] },
  { v: 1, t_ns: 3_000_000_000, speech: true, voice_bearing_deg: 45, align_ms: 20, faces: [] },
] as const;

export const PERSON_AT_SOURCE = [
  { v: 1, t_ns: 4_000_000_000, speech: true, voice_bearing_deg: 45, align_ms: 20, faces: [{ bearing_deg: 45, width_px: 96, age_ms: 100 }] },
  { v: 1, t_ns: 5_000_000_000, speech: true, voice_bearing_deg: 45, align_ms: 20, faces: [{ bearing_deg: 45, width_px: 96, age_ms: 100 }] },
  { v: 1, t_ns: 6_000_000_000, speech: true, voice_bearing_deg: 45, align_ms: 20, faces: [{ bearing_deg: 45, width_px: 96, age_ms: 100 }] },
] as const;
