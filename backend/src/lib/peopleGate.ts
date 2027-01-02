/**
 * HP1, gate v0: a robot turn is answered only when a live face sits in the direction of the voice.
 *
 * The robot's host sends `source_evidence` beside `speaker_evidence`: facts from face boxes and the array's direction angle, never an
 * embedding or a name. Home decides here, so every threshold lives in one place. With the per-robot switch off (the default) nothing
 * changes. With it on, a turn without evidence is dropped: no evidence is not a person.
 */
import { z } from "zod";
import { getDeviceSettingValue } from "@/lib/settings";
import { DEVICE_PEOPLE_GATE_KEY } from "@/settings/peopleGateKeys";

/** A face counts when its bearing is within this many degrees of the voice (design section 3, `B`). */
export const GATE_DIRECTION_TOLERANCE_DEG = 20;
/** The face frame and the direction sample must share one clock to within this many milliseconds (proof line `align_ms<=100`). */
export const GATE_MAX_ALIGN_MS = 100;
/** A box narrower than this is too small to trust as a face in the room (design section 4: 32 pixels). */
export const GATE_MIN_FACE_PX = 32;
/** A face last seen longer ago than this is not live. */
export const GATE_MAX_FACE_AGE_MS = 1500;

/** A moment on the robot's clock in nanoseconds. The robot sends the time since 1970 (about 1.8e18 in 2027), which is a whole number but
 * larger than the largest one zod's `.int()` accepts (9.0e15), so `.int()` here rejected every sample a robot sent and each gate that
 * reads this evidence saw none. A whole, non-negative number of any size is accepted. */
const robotClockNs = z.number().nonnegative().refine((value) => Number.isInteger(value), { message: "t_ns must be a whole number" });

const sourceEvidenceV1Schema = z.object({
  v: z.literal(1),
  /** End of the speech on the robot's clock. */
  t_ns: robotClockNs,
  speech: z.boolean(),
  /** Base-frame bearing of the voice in degrees, left positive; null when the array gave none. */
  voice_bearing_deg: z.number().min(-180).max(180).nullable(),
  /** Largest skew between the face frame and the direction sample, in milliseconds. */
  align_ms: z.number().min(0).max(60_000),
  /** Head yaw in degrees, left positive; absent when the array gave none. */
  head_yaw_deg: z.number().min(-180).max(180).optional(),
  /** True while the camera points toward the voice in this reading, with the head settled and the face finder known to work. */
  looked: z.boolean().optional(),
  faces: z.array(z.object({
    bearing_deg: z.number().min(-180).max(180),
    width_px: z.number().int().positive().max(10_000).optional(),
    age_ms: z.number().min(0).max(600_000),
  }).strict()).max(16),
}).strict();
const sourceEvidenceV2Schema = z.object({
  v: z.literal(2),
  t_ns: robotClockNs,
  speech: z.boolean(),
  voice_bearing_deg: z.number().min(-180).max(180).nullable(),
  align_ms: z.number().min(0).max(60_000),
  head_yaw_deg: z.number().min(-180).max(180).nullable().optional(),
  looked: z.boolean().optional(),
  self_voice: z.boolean().optional(),
  replay_suspect: z.boolean().optional(),
  faces: z.array(z.object({
    bearing_deg: z.number().min(-180).max(180),
    width_px: z.number().int().min(1).max(10_000).nullable().optional(),
    age_ms: z.number().min(0).max(600_000),
    lip_activity: z.number().min(0).max(1).nullable().optional(),
  }).strict()).max(16),
  beams: z.array(z.object({
    bearing_deg: z.number().min(-180).max(180),
    speech_energy: z.number().nonnegative(),
    kind: z.enum(["focused", "free", "selected"]),
  }).strict()).max(4).nullable().optional(),
  mic_levels_dbfs: z.array(z.number().min(-120).max(0)).max(8).nullable().optional(),
  bearing_spread_deg: z.number().min(0).max(180).nullable().optional(),
  level_delta_db: z.number().min(-120).max(120).nullable().optional(),
  direct_reverb_ratio_db: z.number().min(-120).max(120).nullable().optional(),
  mic_coherence: z.number().min(0).max(1).nullable().optional(),
  // How busy the room sounds, for the busy-room switch (hearingHelp.ts). Memory only.
  room: z.object({
    talk_share: z.number().min(0).max(1).nullable(),
    talk_through_wake: z.number().int().min(0).max(1).nullable(),
    directions_deg: z.array(z.number().min(-180).max(180)).max(4).nullable(),
    background_dbfs: z.number().min(-120).max(0).nullable(),
  }).strict().nullable().optional(),
}).strict();
export const sourceEvidenceSchema = z.union([sourceEvidenceV1Schema, sourceEvidenceV2Schema]);
export type SourceEvidence = z.infer<typeof sourceEvidenceSchema>;

export type GateReason = "live_face" | "no_evidence" | "invalid_evidence" | "not_speech" | "no_bearing" | "misaligned" | "no_face_in_direction";
export interface GateVerdict { pass: boolean; reason: GateReason }

function angleGap(a: number, b: number): number {
  const d = Math.abs(a - b) % 360;
  return d > 180 ? 360 - d : d;
}

export function sourceGateVerdict(raw: unknown): GateVerdict {
  if (raw === undefined || raw === null) return { pass: false, reason: "no_evidence" };
  const parsed = sourceEvidenceSchema.safeParse(raw);
  if (!parsed.success) return { pass: false, reason: "invalid_evidence" };
  const ev = parsed.data;
  if (!ev.speech) return { pass: false, reason: "not_speech" };
  if (ev.voice_bearing_deg === null) return { pass: false, reason: "no_bearing" };
  if (ev.align_ms > GATE_MAX_ALIGN_MS) return { pass: false, reason: "misaligned" };
  const bearing = ev.voice_bearing_deg;
  const live = ev.faces.some((f) => (f.width_px ?? 0) >= GATE_MIN_FACE_PX && f.age_ms <= GATE_MAX_FACE_AGE_MS && angleGap(f.bearing_deg, bearing) <= GATE_DIRECTION_TOLERANCE_DEG);
  return live ? { pass: true, reason: "live_face" } : { pass: false, reason: "no_face_in_direction" };
}

export function peopleGateOn(deviceId: string | undefined): boolean {
  return !!deviceId && getDeviceSettingValue(deviceId, DEVICE_PEOPLE_GATE_KEY) === true;
}

/** The route's one question: should this turn be dropped before any work? Any turn from a device with the switch on can be, whatever
 *  surface it claims: a robot's session cannot dodge the gate by calling itself chat. A person's own session has no device, so it never is. */
export function robotTurnDropped(deviceId: string | undefined, rawSourceEvidence: unknown): GateVerdict | null {
  if (!peopleGateOn(deviceId)) return null;
  const verdict = sourceGateVerdict(rawSourceEvidence);
  return verdict.pass ? null : verdict;
}

export const SOURCE_NOT_PERSON_CODE = "source_not_person";
export const SOURCE_NOT_PERSON_LINE = "That sound did not come from a person the robot can see, so it did not answer.";
