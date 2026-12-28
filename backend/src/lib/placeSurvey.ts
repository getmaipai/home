// PLACE-03: a robot's survey of the spot it was set down on (docs/design/place-memory-2026-12-15.md, section 3.2; RULES.md Place memory).
// The robot posts one JPEG per head angle. Each is looked at once: the Stack's Look finds the things, people and screens are masked, the
// Stack fingerprints the rest, and the picture is dropped when the call returns. What waits for the end of the survey is numbers and
// words in this process's memory only (R1); on finish Home matches them against the known places and writes records, never a picture.
import { getStackClient } from "@/lib/stackEngine";
import sharp from "sharp";
import { activeTurnCount } from "@/lib/turnActivity";
import { AUTOMATIC_PLACE_AND_THING_RECORD_MERGING_ENABLED, createPlace, listPlaces, matchSurvey, mergeDuplicatePlaces, recordSighting, type Survey, type SurveyThing, type SurveyView } from "@/lib/placeMemory";
import { getDeviceById } from "@/lib/devices";
import { ACCEPT_SCORE, rankPlaces } from "@/lib/placeMatch";
import { noteFinishedSurvey } from "@/lib/placeRoom";
import { maskBoxes, queueLookups, readBrands, mergeReadIntoThings, type ReadThing } from "@/lib/placeLookup";
import type { ThingClass } from "@/lib/placeMatch";
import { canonicalPlaceLabel, fixedFirstLabels } from "@/lib/placeLabels";
import { setRobotBearingOffset } from "@/lib/findAim";
import { recognize } from "@/lib/perception/recognize";
import type { Geometry } from "@/lib/findThing";
import { directionOf } from "@/lib/findThing";
import { DEFAULT_ROBOT_GEOMETRY, geometryOf } from "@/lib/robotGeometry";

/** The fingerprint model the Stack pins (modelCatalog.ts, image-tool-dinov2-base). Vectors are only compared when this matches. */
export const PLACE_MODEL_ID = "image-tool-dinov2-base";
export const PLACE_MODEL_SHA256 = "320d1012a6fc65b101fc85ca30ee7a47b2e4f6a2e8bd78fb9d7036def0e30cb0";

const MAX_FRAMES = 12;
const SURVEY_TTL_MS = 10 * 60_000;
const MAX_OPEN_SURVEYS = 8;
/** The camera's horizontal field of view, used to turn where a thing sits in the picture into a bearing. */
const SAME_THING_DEG = 25;
const SCREEN_LABELS = new Set(["tv", "laptop", "monitor", "cell phone"]);
/** PLACE-06a: the classes a read may name. Each one gets its own box masked before the fingerprint. */
const READ_MASK_CLASSES: ReadonlySet<ThingClass> = new Set(["screen", "framed_picture", "mirror", "window"]);
const PET_LABELS = new Set(["cat", "dog", "bird"]);
const LOOK_TIMEOUT_MS = 20_000;

export interface SeenBox {
  label: string;
  score: number;
  box: number[];
}

export interface SurveyDeps {
  look(jpeg: Uint8Array): Promise<{ objects: SeenBox[] } | null>;
  fingerprint(jpeg: Uint8Array, options: { masks: number[][] }): Promise<{ vector: number[]; model_id: string; model_sha256: string } | null>;
  geometry?(sourceId: string): Geometry | null;
  recognize?(sourceId: string, jpeg: Uint8Array, yawDeg: number, pitchDeg: number): Promise<SeenBox[]>;
}

interface Pending {
  deviceId: string;
  views: SurveyView[];
  things: SurveyThing[];
  expiresAt: number;
}
const open = new Map<string, Pending>();
const candidates = new Map<string, Pending>();
const CANDIDATE_TTL_MS = 24 * 60 * 60_000;

export function __resetSurveysForTests(): void {
  open.clear();
  candidates.clear();
  depsForTests = null;
}

/** A person's room name resolves any waiting first-survey candidate immediately. */
export function clearPlaceCandidate(deviceId: string): void { candidates.delete(deviceId); }

let depsForTests: SurveyDeps | null = null;
/** Test seam: a survey without a Stack. */
export function __setSurveyDepsForTests(deps: SurveyDeps | null): void {
  depsForTests = deps;
}

function classOf(label: string): ThingClass {
  if (SCREEN_LABELS.has(label)) return "screen";
  if (PET_LABELS.has(label)) return "pet";
  return "object";
}

function classForCanonicalLabel(label: string): ThingClass {
  return classOf(canonicalPlaceLabel(label));
}

function boxesOf(things: SurveyThing[]): Map<string, number[]> {
  return new Map(things.flatMap((thing) => (thing.box ? [[`${thing.label}||`, thing.box] as [string, number[]]] : [])));
}

function sweepOld(now: number): void {
  for (const [key, one] of open) if (one.expiresAt <= now) open.delete(key);
  for (const [deviceId, one] of candidates) if (one.expiresAt <= now) candidates.delete(deviceId);
}

/** One glance can look like any room; two that agree are enough for the robot to stop looking. */
const RECOGNIZE_AFTER_FRAMES = 2;

export type FrameOutcome = { ok: true; frames: number; recognized: boolean } | { ok: false; code: "stack_unavailable" | "too_many_frames" | "too_many_surveys"; error: string };

export interface FrameInput {
  deviceId: string;
  surveyId: string;
  jpeg: Uint8Array;
  yawDeg: number;
  pitchDeg: number;
  light: "dark" | "dim" | "bright";
}

export async function acceptSurveyFrame(input: FrameInput, given?: SurveyDeps): Promise<FrameOutcome> {
  const deps = given ?? depsForTests ?? stackDeps;
  const now = Date.now();
  sweepOld(now);
  const key = `${input.deviceId}:${input.surveyId}`;
  const existing = open.get(key);
  if (!existing && open.size >= MAX_OPEN_SURVEYS) return { ok: false, code: "too_many_surveys", error: "Too many surveys are open at once. Finish or wait for one to expire, then start again." };
  if (existing && existing.views.length >= MAX_FRAMES) return { ok: false, code: "too_many_frames", error: `A survey takes at most ${MAX_FRAMES} pictures. Finish this one and start another.` };
  const sourceId = `source-robot-${input.deviceId.replace(/[^a-z0-9-]/g, "-").toLowerCase()}`;
  const geometry = geometryOf(input.deviceId) ?? deps.geometry?.(sourceId) ?? DEFAULT_ROBOT_GEOMETRY;
  const found = deps.recognize ? await deps.recognize(sourceId, input.jpeg, input.yawDeg, input.pitchDeg) : (await deps.look(input.jpeg))?.objects ?? [];
  // P3: people and screens are masked before the fingerprint, so neither shapes the place's vector.
  const masks = found.filter((one) => one.label === "person" || classOf(one.label) === "screen").map((one) => one.box);
  // PLACE-05 step 1: black out every person and screen box before the picture goes to the vision role. A picture that cannot be
  // masked is never read (P3), and the read is awaited so no picture outlives this call (R1). It waits for no chat turn: it skips.
  let read: ReadThing[] | null = null;
  if (activeTurnCount() === 0) {
    try {
      const meta = await sharp(input.jpeg).metadata();
      if (meta.width && meta.height) read = await readBrands(await maskBoxes(input.jpeg, masks, meta.width, meta.height));
    } catch {
      // A masking or read failure is skipped quietly; the survey still works.
    }
  }
  // PLACE-06a: whatever the read called a screen, framed picture, mirror or window joins the masks, so those boxes reach the model too.
  for (const one of read ?? []) if (one.class && READ_MASK_CLASSES.has(one.class) && one.box) masks.push(one.box);
  const print = await deps.fingerprint(input.jpeg, { masks });
  if (!print) return { ok: false, code: "stack_unavailable", error: "The Stack could not fingerprint this picture. Check that the Look part is installed, then survey again." };
  const things: SurveyThing[] = found
    .filter((one) => one.label !== "person")
    .map((one) => ({ label: canonicalPlaceLabel(one.label), class: classForCanonicalLabel(one.label), ...directionOf(one.box as [number, number, number, number], { yaw_deg: input.yawDeg, pitch_deg: input.pitchDeg, body_yaw_deg: 0, settled: true }, geometry), source_id: sourceId, score: one.score, box: one.box }));
  const entry: Pending = existing ?? { deviceId: input.deviceId, views: [], things: [], expiresAt: now + SURVEY_TTL_MS };
  entry.views.push({ yaw_deg: input.yawDeg, pitch_deg: input.pitchDeg, light: input.light, model_id: print.model_id, model_sha256: print.model_sha256, vector: print.vector });
  for (const thing of things) {
    const same = entry.things.find((one) => one.label === thing.label && Math.abs(one.bearing_deg - thing.bearing_deg) <= SAME_THING_DEG);
    if (!same) entry.things.push(thing);
  }
  if (read?.length) entry.things.splice(0, entry.things.length, ...mergeReadIntoThings(entry.things, read, boxesOf(things)));
  open.set(key, entry);
  const recognized = entry.views.length >= RECOGNIZE_AFTER_FRAMES && matchSurvey({ views: entry.views, things: entry.things }).verdict === "known";
  return { ok: true, frames: entry.views.length, recognized };
}

/** The robot names the room from the things that make it its own. A person can rename it. */
export function nameFor(things: SurveyThing[]): string {
  const labels = fixedFirstLabels(things.filter((one) => one.class === "object").map((one) => one.label)).slice(0, 2);
  if (labels.length === 0) return "A new room";
  return `The room with the ${labels.join(" and the ")}`;
}

export type FinishOutcome =
  | { ok: true; verdict: "known" | "new" | "unsure"; place_id: string | null; place_name: string | null; seen_again: number; added: number; dropped: number; repeated: boolean }
  | { ok: false; code: "no_frames"; error: string };

export async function finishSurvey(input: { deviceId: string; surveyId: string; now: string }): Promise<FinishOutcome> {
  const key = `${input.deviceId}:${input.surveyId}`;
  const pending = open.get(key);
  open.delete(key);
  if (!pending || pending.views.length === 0) return { ok: false, code: "no_frames", error: "This survey has no pictures. Post at least one picture before finishing." };
  const survey: Survey = { views: pending.views, things: pending.things };
  const nowMs = Date.now();
  for (const [deviceId, candidate] of candidates) if (candidate.expiresAt <= nowMs) candidates.delete(deviceId);
  if (AUTOMATIC_PLACE_AND_THING_RECORD_MERGING_ENABLED) mergeDuplicatePlaces();
  const match = matchSurvey(survey);
  if (match.verdict === "known" && match.placeId) {
    candidates.delete(input.deviceId);
    const counts = recordSighting(match.placeId, survey, input.now);
    setRobotBearingOffset(input.deviceId, counts.offsetDeg);
    if (AUTOMATIC_PLACE_AND_THING_RECORD_MERGING_ENABLED) mergeDuplicatePlaces();
    // PLACE-05 step 2: queue the after-survey lookups in the background; the response below is never delayed by them.
    queueLookups(match.placeId, pending.things, getDeviceById(input.deviceId)?.personId ?? null);
    // PLACE-04: this robot is in that place from now on, so its next turn knows where it stands.
    const noted = noteFinishedSurvey({ deviceId: input.deviceId, verdict: "known", placeId: match.placeId, placeName: nameOf(match.placeId), seenAgain: counts.seen_again, added: counts.added, dropped: counts.dropped, survey });
    return { ok: true, verdict: "known", place_id: match.placeId, place_name: nameOf(match.placeId), ...counts, repeated: noted.repeated };
  }
  if (match.verdict === "unsure") {
    if (match.placeId) candidates.delete(input.deviceId);
    const noted = noteFinishedSurvey({ deviceId: input.deviceId, verdict: "unsure", placeId: match.placeId, placeName: match.placeId ? nameOf(match.placeId) : null, seenAgain: 0, added: 0, dropped: 0, survey });
    return { ok: true, verdict: "unsure", place_id: match.placeId, place_name: match.placeId ? nameOf(match.placeId) : null, seen_again: 0, added: 0, dropped: 0, repeated: noted.repeated };
  }
  if (survey.views.length < 3) {
    const noted = noteFinishedSurvey({ deviceId: input.deviceId, verdict: "unsure", placeId: null, placeName: null, seenAgain: 0, added: 0, dropped: 0, survey });
    return { ok: true, verdict: "unsure", place_id: null, place_name: null, seen_again: 0, added: 0, dropped: 0, repeated: noted.repeated };
  }
  const previous = candidates.get(input.deviceId);
  const sameModel = !!previous && previous.views.length > 0 && previous.views.every((view) => survey.views.every((next) => next.model_sha256 === view.model_sha256));
  const agreement = previous && sameModel ? rankPlaces(
    { views: survey.views.map((view) => view.vector), things: survey.things.map((thing) => ({ label: thing.label, class: thing.class, bearing_deg: thing.bearing_deg, brand: thing.brand ?? null })), yaws: survey.views.map((view) => view.yaw_deg) },
    [{ id: "pending", views: previous.views.map((view) => view.vector), things: previous.things.map((thing, index) => ({ id: `pending-${index}`, label: thing.label, class: thing.class, bearing_deg: thing.bearing_deg, brand: thing.brand ?? null, stability: 1, distinctiveness: 1, times_seen: 1, times_missed: 0 })) }],
  )[0]?.score ?? 0 : 0;
  if (!previous || !sameModel || agreement < ACCEPT_SCORE) {
    candidates.set(input.deviceId, { ...pending, expiresAt: nowMs + CANDIDATE_TTL_MS });
    const noted = noteFinishedSurvey({ deviceId: input.deviceId, verdict: "unsure", placeId: null, placeName: null, seenAgain: 0, added: 0, dropped: 0, survey });
    return { ok: true, verdict: "unsure", place_id: null, place_name: null, seen_again: 0, added: 0, dropped: 0, repeated: noted.repeated };
  }
  candidates.delete(input.deviceId);
  const combined: Survey = {
    views: [...previous.views, ...survey.views],
    things: [...previous.things],
  };
  for (const thing of survey.things) {
    if (!combined.things.some((one) => one.class === thing.class && canonicalPlaceLabel(one.label) === canonicalPlaceLabel(thing.label) && Math.abs(one.bearing_deg - thing.bearing_deg) <= SAME_THING_DEG)) combined.things.push(thing);
  }
  const id = createPlace({ name: nameFor(combined.things), views: [], things: [], now: input.now });
  recordSighting(id, combined, input.now);
  setRobotBearingOffset(input.deviceId, 0);
  if (AUTOMATIC_PLACE_AND_THING_RECORD_MERGING_ENABLED) mergeDuplicatePlaces();
  // PLACE-05 step 2: a new place gets its lookups queued too, once its records exist.
  queueLookups(id, combined.things, getDeviceById(input.deviceId)?.personId ?? null);
  const added = combined.things.filter((one) => one.class === "object").length;
  const noted = noteFinishedSurvey({ deviceId: input.deviceId, verdict: "new", placeId: id, placeName: nameOf(id), seenAgain: 0, added, dropped: 0, survey: combined });
  return { ok: true, verdict: "new", place_id: id, place_name: nameOf(id), seen_again: 0, added, dropped: 0, repeated: noted.repeated };
}

function nameOf(placeId: string): string | null {
  return listPlaces().find((place) => place.id === placeId)?.name ?? null;
}

const asNumbers = (value: unknown): number[] | null => (Array.isArray(value) && value.length === 4 && value.every((n) => typeof n === "number") ? (value as number[]) : null);

/** The real Stack: Look for the things and boxes, the place route for the fingerprint. A refusal or failure is a plain null. */
export const stackDeps: SurveyDeps = {
  geometry(sourceId) {
    const deviceId = sourceId.replace(/^source-robot-/, "");
    return geometryOf(deviceId);
  },
  async recognize(sourceId, jpeg, yawDeg, pitchDeg) {
    const geometry = geometryOf(sourceId.replace(/^source-robot-/, "")) ?? this.geometry?.(sourceId) ?? null;
    const result = await recognize({ source_id: sourceId, media: { kind: "inline" }, context: { surface: "robot", asker_id: null, want: ["objects"], deadline_ms: 5000, learn: false } }, jpeg, {
      ...(geometry ? { geometry, pose: { yaw_deg: yawDeg, pitch_deg: pitchDeg, body_yaw_deg: 0, settled: true } } : {}),
    });
    return result.objects.filter((one) => one.box).map((one) => ({ label: one.label, score: one.score, box: one.box! }));
  },
  async look(jpeg) {
    try {
      const form = new FormData();
      form.set("image", new Blob([jpeg], { type: "image/jpeg" }), "camera.jpg");
      form.set("source", "robot-survey");
      form.set("detail", "fast");
      const raw = (await getStackClient().look(form, { signal: AbortSignal.timeout(LOOK_TIMEOUT_MS) })) as { objects?: unknown };
      const objects: SeenBox[] = [];
      for (const entry of Array.isArray(raw.objects) ? raw.objects : []) {
        const one = entry as { label?: unknown; score?: unknown; box?: unknown };
        const box = asNumbers(one.box);
        if (typeof one.label === "string" && box) objects.push({ label: one.label, score: typeof one.score === "number" ? one.score : 0, box });
      }
      return { objects };
    } catch {
      return null;
    }
  },
  async fingerprint(jpeg, options) {
    try {
      const form = new FormData();
      form.set("image", new Blob([jpeg], { type: "image/jpeg" }), "camera.jpg");
      form.set("source", "robot-survey");
      if (options.masks.length > 0) form.set("masks", JSON.stringify(options.masks));
      const raw = (await getStackClient().placeFingerprint(form, { signal: AbortSignal.timeout(LOOK_TIMEOUT_MS) })) as { vector_b64?: unknown; dims?: unknown; model?: unknown };
      if (typeof raw.vector_b64 !== "string" || raw.model !== PLACE_MODEL_ID) return null;
      const bytes = Buffer.from(raw.vector_b64, "base64");
      const floats = new Float32Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
      if (floats.length !== raw.dims) return null;
      return { vector: Array.from(floats), model_id: PLACE_MODEL_ID, model_sha256: PLACE_MODEL_SHA256 };
    } catch {
      return null;
    }
  },
};
