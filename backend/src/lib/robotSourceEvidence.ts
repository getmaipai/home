// Talk timing step 2: what the robot saw while one line was spoken, added up on the hub. Facts from the robot, thresholds here, no picture and no name.
import { isAdultRole } from "@/lib/audience";
import { GATE_DIRECTION_TOLERANCE_DEG, GATE_MAX_FACE_AGE_MS, sourceEvidenceSchema } from "@/lib/peopleGate";

/** The face reading and the direction reading may be this far apart in time on the duplex path (the robot polls five times a second). */
export const DUPLEX_MAX_ALIGN_MS = 500;
/** A face, or its absence, must show in this many samples of one line to count; one sample is a flicker. */
export const MIN_AGREEING_SAMPLES = 2;
/** A direction found empty in this many lines is a suspected loudspeaker. */
export const EMPTY_LOOKS_FOR_LOUDSPEAKER = 2;
/** Two directions closer than this, in radians, are the same place. */
export const SAME_PLACE_RAD = 0.35;

export interface EvidenceSummary { samples: number; faceAtVoice: boolean; looked: boolean; noFaceAtVoice: boolean; faceElsewhere: boolean; /** Recorded v2 facts for later fusion; never read by a verdict or gate. */ strongestBeam?: { bearing_deg: number; speech_energy: number }; micLevelSpreadDb?: number; /** A face at the voice AND a place the robot looked at and found empty, in one line: a person talking over a loudspeaker. Present only when true. */ mixed?: true; /** The bot's own evidence flagged its own playback in enough samples (v2 `self_voice`). Present only when true. */ selfVoice?: true }

const TWO_PI = Math.PI * 2;

/** The gap between two bearings in degrees, wrapped to 0 to 180. */
function degreeGap(a: number, b: number): number {
  const d = Math.abs(a - b) % 360;
  return d > 180 ? 360 - d : d;
}

/** The distance between two directions on the circle, in radians, 0 to pi. */
function circleGap(a: number, b: number): number {
  const d = Math.abs(a - b) % TWO_PI;
  return d > Math.PI ? TWO_PI - d : d;
}

export function summarizeEvidence(raw: unknown[]): EvidenceSummary {
  let samples = 0;
  let atVoiceCount = 0;
  let emptyCount = 0;
  let looked = false;
  let faceElsewhere = false;
  let strongestBeam: EvidenceSummary["strongestBeam"];
  let micLevelSpreadDb: number | undefined;
  let selfCount = 0;
  for (const item of raw) {
    const parsed = sourceEvidenceSchema.safeParse(item);
    if (!parsed.success || !parsed.data.speech) continue;
    samples += 1;
    const ev = parsed.data;
    if (ev.v === 2) {
      if (ev.self_voice === true) selfCount += 1;
      const beam = ev.beams?.reduce<(typeof ev.beams extends (infer B)[] | null | undefined ? B : never) | undefined>((best, current) => !best || current.speech_energy > best.speech_energy ? current : best, undefined);
      if (beam && (!strongestBeam || beam.speech_energy > strongestBeam.speech_energy)) strongestBeam = { bearing_deg: beam.bearing_deg, speech_energy: beam.speech_energy };
      if (typeof ev.level_delta_db === "number") micLevelSpreadDb = ev.level_delta_db;
    }
    const bearing = ev.voice_bearing_deg;
    const aligned = bearing !== null && ev.align_ms <= DUPLEX_MAX_ALIGN_MS;
    const live = ev.faces.filter((f) => f.age_ms <= GATE_MAX_FACE_AGE_MS);
    const atVoice = aligned && live.some((f) => degreeGap(f.bearing_deg, bearing as number) <= GATE_DIRECTION_TOLERANCE_DEG);
    if (atVoice) atVoiceCount += 1;
    if (ev.looked === true) {
      looked = true;
      if (aligned && !atVoice) emptyCount += 1;
    }
    if (live.some((f) => !(aligned && degreeGap(f.bearing_deg, bearing as number) <= GATE_DIRECTION_TOLERANCE_DEG))) faceElsewhere = true;
  }
  const faceAtVoice = atVoiceCount >= MIN_AGREEING_SAMPLES;
  const mixed = faceAtVoice && emptyCount >= MIN_AGREEING_SAMPLES;
  return {
    samples,
    faceAtVoice,
    looked,
    noFaceAtVoice: !faceAtVoice && emptyCount >= MIN_AGREEING_SAMPLES,
    faceElsewhere,
    ...(strongestBeam ? { strongestBeam } : {}),
    ...(micLevelSpreadDb === undefined ? {} : { micLevelSpreadDb }),
    ...(mixed ? { mixed: true as const } : {}),
    ...(selfCount >= MIN_AGREEING_SAMPLES ? { selfVoice: true as const } : {}),
  };
}

interface EmptyEntry { direction: number; count: number }

export interface EmptyDirections {
  note(directionRad: number | undefined, summary: EvidenceSummary): void;
  suspected(directionRad: number | undefined): boolean;
  /** The marked places, for tests and diagnostics. */
  entries(): Array<{ direction: number; count: number }>;
}

export function makeEmptyDirections(): EmptyDirections {
  const entries: EmptyEntry[] = [];
  const find = (direction: number): EmptyEntry | undefined => entries.find((e) => circleGap(e.direction, direction) <= SAME_PLACE_RAD);
  return {
    note(directionRad, summary) {
      if (directionRad === undefined || !Number.isFinite(directionRad)) return;
      const entry = find(directionRad);
      if (summary.faceAtVoice) {
        // A person talking over a loudspeaker (a mixed line) does not touch the loudspeaker's mark. A clean face lifts the suspicion but keeps
        // the place one empty look from marked again: a person can stand in front of a TV, and the TV is still there when they stop talking.
        if (entry && summary.mixed !== true) entry.count = EMPTY_LOOKS_FOR_LOUDSPEAKER - 1;
        return;
      }
      if (!summary.noFaceAtVoice) return;
      if (entry) entry.count += 1;
      else entries.push({ direction: directionRad, count: 1 });
      while (entries.length > 16) entries.shift();
    },
    entries: () => entries.map((e) => ({ ...e })),
    suspected(directionRad) {
      if (directionRad === undefined) return false;
      const entry = find(directionRad);
      return !!entry && entry.count >= EMPTY_LOOKS_FOR_LOUDSPEAKER;
    },
  };
}

/**
 * ONE-WIRE-02: who spoke and who is present on the two-way socket, computed here and never taken from the bot (rules 9 and 12).
 * Only a matching voiceprint names the speaker; a face alone names nobody, because Home has no face identity on this wire.
 * The speaker counts as alone only when the voice matched, the camera was recently looking, a live face sat at the voice, and no other
 * face showed. What stays inherent to a face-based "alone" (R5): a person out of the camera's view reads as absent.
 */
export function homeSpeakerEvidence(input: { voice: "agree" | "disagree" | null; faces: EvidenceSummary | undefined; lookedRecently: boolean; actorId: string; actorRole: string }): { speakerEvidence: { person: string | null; basis: "voice" | "voice_and_face" | "unknown"; level: "confirmed" | "unknown" }; present: Array<{ person: string | null; basis: "voice" | "voice_and_face" | "unknown"; level: "confirmed" | "unknown" }> } {
  // R5: a speaker is named only for an adult. A child's or teen's voice never opens memory, whatever the voice check said.
  if (input.voice !== "agree" || !isAdultRole(input.actorRole)) return { speakerEvidence: { person: null, basis: "unknown", level: "unknown" }, present: [] };
  const withFace = input.faces?.faceAtVoice === true;
  const speaker = { person: input.actorId, basis: withFace ? "voice_and_face" as const : "voice" as const, level: "confirmed" as const };
  return { speakerEvidence: speaker, present: withFace && input.lookedRecently && !input.faces?.faceElsewhere ? [speaker] : [] };
}


/** Which face the voice came from, counted from the robot's left among the faces it saw. Null unless enough samples agree on one. */
export function voiceFacePlace(raw: unknown[] | undefined): { rank: number; total: number } | null {
  const votes = new Map<string, { rank: number; total: number; count: number }>();
  for (const item of raw ?? []) {
    const parsed = sourceEvidenceSchema.safeParse(item);
    if (!parsed.success || !parsed.data.speech) continue;
    const ev = parsed.data;
    const bearing = ev.voice_bearing_deg;
    if (bearing === null || ev.align_ms > DUPLEX_MAX_ALIGN_MS) continue;
    const live = ev.faces.filter((f) => f.age_ms <= GATE_MAX_FACE_AGE_MS);
    const near = live.filter((f) => degreeGap(f.bearing_deg, bearing) <= GATE_DIRECTION_TOLERANCE_DEG);
    if (near.length !== 1) continue;
    const rank = live.filter((f) => f.bearing_deg > near[0]!.bearing_deg).length;
    const key = `${rank}/${live.length}`;
    votes.set(key, { rank, total: live.length, count: (votes.get(key)?.count ?? 0) + 1 });
  }
  const best = [...votes.values()].sort((a, b) => b.count - a.count)[0];
  return best && best.count >= MIN_AGREEING_SAMPLES ? { rank: best.rank, total: best.total } : null;
}

/** Samples Home received within this many seconds of the line's end count as a recent look. */
export const RECENT_LOOK_S = 2;

/** A recent look: at least one sample says the camera was looking AND Home itself received it moments ago. Fails closed when the age is unknown, negative (the clock stepped back) or not a number. */
export function lookedRecently(raw: unknown[] | undefined, ageS: number[] | undefined): boolean {
  if (!raw || !ageS || ageS.length !== raw.length) return false;
  return raw.some((item, i) => {
    const parsed = sourceEvidenceSchema.safeParse(item);
    return parsed.success && parsed.data.speech && parsed.data.looked === true && Number.isFinite(ageS[i]) && (ageS[i] as number) >= 0 && (ageS[i] as number) <= RECENT_LOOK_S;
  });
}
