// ROBOT-FACE-NAMING (owner-approved 2026-12-13, RULES.md "Robot vision"): a robot's camera picture can carry names. The hub matches the
// faces in that picture against the face prints the household consented to, and keeps only the names it matched, in this process's
// memory, for as long as the scene they came from lasts. Recognition only names: it never raises an age band, opens memory or authorizes
// an action. Nothing here writes the picture or the vectors to disk, logs them, stores them or returns them through a route.
import { robotCompanionOf } from "@/lib/robotCompanion";
import { eq, inArray } from "drizzle-orm";
import sharp from "sharp";
import { db } from "@/db";
import { getDeviceById } from "@/lib/devices";
import { audienceBand, isGuestRole } from "@/lib/audience";
import { people } from "@/db/schema";
import { listPrintsForSync, visionWatchOf } from "@/lib/biometricPrints";
import { detectFaces, embedFace, faceCosine, type Face } from "@/lib/pictures/likeness/faces";
import { nameUnnamedFace, namedMetFaces, seenBefore } from "@/lib/perception/seenBefore";
import { forgetFacesInView, noteUnnamedInView } from "@/lib/perception/faceInView";
import { noteMouth, speakingFaces, type SpeakingCandidate } from "@/lib/perception/speakingMouth";
import { maskPictured } from "@/lib/picturedRegions";
import { LEARN_AT_HOME_KEY } from "@/lib/perception/meetVoice";
import { setFaceHooks, type EnrolledFace, type FaceRecognition, type FaceWatchLevel } from "@/lib/robotVision";
import { getDeviceSettingValue, getHouseholdSettingValue } from "@/lib/settings";
import { getStackClient } from "@/lib/stackEngine";
import { forgetAttributes, noteAttributes } from "@/lib/perception/personAttributes";

/** A face counts as this person once its vector is at least this close to one of that person's prints. */
export const FACE_MATCH_THRESHOLD = 0.4;

/** Owner ruling 2026-12-13: every enrolled person is named, children and teens included. A print counts unless that person's
 * vision_watch, or the robot's robot.camera.watch_level, is explicitly "off". Person level "presence" (the default) counts. */
export function namedUnder(watch: FaceWatchLevel, device: FaceWatchLevel): boolean {
  return watch !== "off" && device !== "off";
}

/** This robot's own `robot.camera.watch_level`, read the way every other device setting is read. */
export function robotCameraWatchLevel(deviceId: string): FaceWatchLevel {
  const value = getDeviceSettingValue(deviceId, "robot.camera.watch_level");
  return value === "off" || value === "presence" || value === "identify" ? value : "identify";
}

/** Every live face print of every enrolled person, each with the name it belongs to. An empty list means recognition never runs and no
 * model loads. */
export function enrolledFaces(deviceId: string): EnrolledFace[] {
  const prints = [
    ...listPrintsForSync().filter((print) => print.modality === "face").map((print) => ({ person_id: print.person_id, vision_watch: print.vision_watch, embedding: print.embedding as ArrayLike<number> })),
    // PERCEPT-50: people met at home and named from their voice; the hub matches them, nothing is synced.
    // Only while the household still lets Home learn people, and at each person's own watch level.
    ...(getHouseholdSettingValue(LEARN_AT_HOME_KEY) === true ? namedMetFaces(robotCompanionOf(deviceId)?.id ?? null) : [])
      .map((face) => ({ person_id: face.personId, vision_watch: visionWatchOf(face.personId), embedding: face.embedding as ArrayLike<number> })),
  ];
  if (!prints.length) return [];
  const ids = [...new Set(prints.map((print) => print.person_id))];
  const named = new Map(db.select({ id: people.id, displayName: people.displayName }).from(people).where(inArray(people.id, ids)).all().map((row) => [row.id, row.displayName]));
  const faces: EnrolledFace[] = [];
  for (const print of prints) {
    const name = named.get(print.person_id);
    if (!name) continue;
    faces.push({ personId: print.person_id, name, watch: print.vision_watch, embedding: Float32Array.from(print.embedding) });
  }
  return faces;
}

/** The household members (never a guest) this robot may look for: each has a live face print and naming is not off for them or the robot. */
export function searchablePeople(deviceId: string): Array<{ personId: string; name: string }> {
  const device = robotCameraWatchLevel(deviceId);
  const found = new Map<string, string>();
  for (const face of enrolledFaces(deviceId)) {
    const role = db.select({ role: people.role, deletedAt: people.deletedAt }).from(people).where(eq(people.id, face.personId)).get();
    if (role && !role.deletedAt && !isGuestRole(role.role) && namedUnder(face.watch, device)) found.set(face.personId, face.name);
  }
  return [...found].map(([personId, name]) => ({ personId, name }));
}

/** Where one searched-for person's face is in one picture, as fractions [x1, y1, x2, y2]. It only matches: no unnamed face is
 * remembered, no attributes are guessed, and nothing is kept. */
export async function locatePerson(jpeg: Uint8Array, deviceId: string, personId: string): Promise<Array<[number, number, number, number]>> {
  if (!searchablePeople(deviceId).some((person) => person.personId === personId)) return [];
  // PLACE-06: a face on a screen or in a photograph is nobody here.
  const safe = await maskPictured(jpeg);
  if (!safe) return [];
  const enrolled = enrolledFaces(deviceId);
  const seam = seamForTests ?? LOCAL_SEAM;
  try {
    const png = await seam.toPng(safe);
    const { width, height } = await sharp(Buffer.from(png)).metadata();
    if (!width || !height) return [];
    const boxes: Array<[number, number, number, number]> = [];
    for (const face of await seam.detect(png)) {
      const vector = await seam.embed(png, face);
      if (!vector || bestMatch(vector, enrolled, enrolled)?.personId !== personId) continue;
      const [x, y, w, h] = face.bbox;
      boxes.push([x / width, y / height, (x + w) / width, (y + h) / height]);
    }
    return boxes;
  } catch {
    return [];
  }
}

/** True while this person may still be named: their face print is live, they are not deleted, and their watch level is not now off. */
export function stillNameable(personId: string): boolean {
  return listPrintsForSync().some((print) => print.person_id === personId && print.vision_watch !== "off")
    || (getHouseholdSettingValue(LEARN_AT_HOME_KEY) === true && visionWatchOf(personId) !== "off" && namedMetFaces(undefined).some((face) => face.personId === personId));
}

/** The local face models behind recognition, as one seam so a test can drive them without ONNX. `embed` answers null when the model
 * could not read this face; the caller then counts that face as unrecognized rather than guessing. */
export interface FaceModelSeam {
  toPng(jpeg: Uint8Array): Promise<Uint8Array>;
  detect(png: Uint8Array): Promise<Face[]>;
  embed(png: Uint8Array, face: Face): Promise<Float32Array | null>;
}

const LOCAL_SEAM: FaceModelSeam = {
  async toPng(jpeg) {
    return new Uint8Array(await sharp(Buffer.from(jpeg)).png().toBuffer());
  },
  async detect(png) {
    const found = await detectFaces(png);
    return found.ok ? found.value : [];
  },
  async embed(png, face) {
    const vector = await embedFace(png, face);
    return vector.ok ? vector.value : null;
  },
};

let seamForTests: FaceModelSeam | null = null;
/** Test seam: the face models, without ONNX. */
export function __setFaceModelForTests(seam: FaceModelSeam | null): void {
  seamForTests = seam;
}

/** How far the best person must lead the next person before a face is named. Unmeasured starting value, the same as the voice margin. */
export const FACE_MATCH_MARGIN = 0.05;

/** Each enrolled person's own best score for one face, those that reach the threshold, highest first. */
function scoredPeople(vector: Float32Array, enrolled: EnrolledFace[]): Array<{ personId: string; name: string; score: number }> {
  const best = new Map<string, { personId: string; name: string; score: number }>();
  for (const entry of enrolled) {
    const score = faceCosine(vector, entry.embedding);
    if (score >= FACE_MATCH_THRESHOLD && score > (best.get(entry.personId)?.score ?? -Infinity)) best.set(entry.personId, { personId: entry.personId, name: entry.name, score });
  }
  return [...best.values()].sort((a, b) => b.score - a.score);
}

/** The person to name for one face, or null when nobody reached the threshold or two people are too close to tell apart. Every enrolled
 * person is a rival, including one who is not to be named; only somebody in `naming` can be the answer. */
function bestMatch(vector: Float32Array, naming: EnrolledFace[], enrolled: EnrolledFace[]): { personId: string; name: string; score: number } | null {
  const [first, second] = scoredPeople(vector, enrolled);
  if (!first || (second && first.score - second.score < FACE_MATCH_MARGIN)) return null;
  return naming.some((entry) => entry.personId === first.personId) ? first : null;
}

/** True when this face reaches any enrolled person, named or not: such a face is never treated as a stranger. */
function looksEnrolled(vector: Float32Array, enrolled: EnrolledFace[]): boolean {
  return scoredPeople(vector, enrolled).length > 0;
}

/** PERCEPT-49 (rule I13): an admin turned on remembering unnamed faces for this robot, and its camera is not off. */
export function remembersUnnamed(deviceId: string): boolean {
  return getDeviceSettingValue(deviceId, "robot.perception.seen_before") === true && robotCameraWatchLevel(deviceId) !== "off";
}

/** HUM-54 (rule R1): an admin turned on appearance guesses for this robot, and its camera is not off. */
export function describesFaces(deviceId: string): boolean {
  return getDeviceSettingValue(deviceId, "robot.perception.attributes") === true && robotCameraWatchLevel(deviceId) !== "off";
}

/** Ask the Stack for guesses about the faces already found, and hold them in memory only (personAttributes drops them after 90 seconds).
 * A missing component or a failed call leaves the look as it was. Nothing is logged. */
async function guessAttributes(jpeg: Uint8Array, deviceId: string, faces: Array<{ box: Face["bbox"]; personId: string | null }>): Promise<void> {
  const client = getStackClient();
  if (!client.faceAttributes) return;
  const asked = [...faces].sort((a, b) => a.box[0] - b.box[0]).slice(0, 8);
  const form = new FormData();
  form.append("image", new Blob([new Uint8Array(jpeg)], { type: "image/jpeg" }), "frame.jpg");
  form.append("boxes", JSON.stringify(asked.map(({ box }) => box)));
  try {
    const { faces: guessed } = await client.faceAttributes(form, { signal: AbortSignal.timeout(5_000) });
    let unknown = 0;
    noteAttributes(deviceId, asked.flatMap(({ personId }, index) => {
      const attrs = guessed[index];
      const key = personId ?? `unknown:${++unknown}`;
      return attrs ? [{ key, attrs }] : [];
    }), Date.now());
  } catch {
    return;
  }
}

/** Match the faces in one picture against the enrolled prints. Each face takes its best match, a person is named once however many
 * faces of theirs are in the picture, and every face that reached nobody is counted as unknown. A picture the models cannot read is
 * simply nothing recognized. */
export async function recognizeFaces(jpeg: Uint8Array, deviceId: string): Promise<FaceRecognition> {
  const enrolled = enrolledFaces(deviceId);
  // When an admin turned on remembering, a face that reached nobody is still checked against the faces this process has
  // already met, so the same unnamed face comes back as the same one. Recognition runs even with nobody enrolled, since there is then
  // nothing to match against but the remembered faces.
  const remember = remembersUnnamed(deviceId);
  const describe = describesFaces(deviceId);
  // PM-R2: this picture is the whole scene, so the faces left in view are the ones it holds.
  if (remember) forgetFacesInView(deviceId);
  if (!describe) forgetAttributes(deviceId);
  if (!enrolled.length && !remember && !describe) return { names: [], unknown: 0 };
  const found: Array<{ box: Face["bbox"]; personId: string | null }> = [];
  // A print counts unless the person or the robot's own camera level is explicitly off. A robot set to off names nobody, and its
  // faces are counted as unrecognized rather than guessed at.
  const device = robotCameraWatchLevel(deviceId);
  const naming = enrolled.filter((entry) => namedUnder(entry.watch, device));
  const seam = seamForTests ?? LOCAL_SEAM;
  let png: Uint8Array;
  try {
    png = await seam.toPng(jpeg);
  } catch {
    return { names: [], unknown: 0 };
  }
  let detected: Face[];
  try {
    detected = await seam.detect(png);
  } catch {
    return { names: [], unknown: 0 };
  }
  const names: Array<{ personId: string; name: string }> = [];
  let unknown = 0;
  let seen = 0;
  for (const face of detected) {
    let vector: Float32Array | null = null;
    try {
      vector = await seam.embed(png, face);
    } catch {
      vector = null;
    }
    const match = vector === null ? null : bestMatch(vector, naming, enrolled);
    // A recognized person who is not to be named is neither described nor mistaken for a stranger.
    if (match !== null || vector === null || !looksEnrolled(vector, enrolled)) found.push({ box: face.bbox, personId: match?.personId ?? null });
    if (match === null) {
      unknown++;
      // Somebody enrolled who is not to be named (watch off) is never remembered as an unnamed face either.
      if (vector !== null && remember && !looksEnrolled(vector, enrolled)) {
        const met = seenBefore(robotCompanionOf(deviceId)?.id ?? null, vector);
        // PM-R2: the face that reached nobody is also left in view, so a heard introduction can name it.
        noteUnnamedInView(deviceId, met.id, Date.now());
        if (met.seenBefore) seen++;
      }
    } else if (!names.some((entry) => entry.personId === match.personId)) names.push({ personId: match.personId, name: match.name });
  }
  if (describe && found.length) await guessAttributes(jpeg, deviceId, found);
  return remember ? { names, unknown, seenBefore: seen } : { names, unknown };
}

/** PERCEPT-50: one picture sent while somebody was talking. A moving mouth on the only face in view becomes evidence. */
export async function speakingFrame(jpeg: Uint8Array, deviceId: string): Promise<void> {
  // One picture at a time per robot: a burst is dropped, never stacked in front of chat.
  if (speakingBusy.has(deviceId)) return;
  speakingBusy.add(deviceId);
  try { await weighSpeakingFrame(jpeg, deviceId); } finally { speakingBusy.delete(deviceId); }
}

const speakingBusy = new Set<string>();

async function weighSpeakingFrame(jpeg: Uint8Array, deviceId: string): Promise<void> {
  if (getHouseholdSettingValue(LEARN_AT_HOME_KEY) !== true || !remembersUnnamed(deviceId)) return;
  // Rules I9 to I13: a child's or a guest's robot never turns watching on to learn anyone.
  const personId = getDeviceById(deviceId)?.personId;
  const person = personId ? db.select().from(people).where(eq(people.id, personId)).get() : undefined;
  if (!person || isGuestRole(person.role) || audienceBand(person) !== "adult") return;
  const seam = seamForTests ?? LOCAL_SEAM;
  const moving = await speakingFaces(deviceId, await seam.detect(await seam.toPng(jpeg)), jpeg);
  if (!moving.length) return;
  // PLACE-06: a face on a screen or in a photograph is nobody here.
  const safe = await maskPictured(jpeg);
  if (!safe) return;
  const png = await seam.toPng(safe);
  const found = await seam.detect(png);
  const enrolled = enrolledFaces(deviceId);
  const candidates: SpeakingCandidate[] = [];
  for (const { face, rank, total } of moving.slice(0, 3)) {
    // The same face must still be there once screens and framed pictures are painted out.
    const real = found.find((other) => Math.hypot(other.bbox[0] - face.bbox[0], other.bbox[1] - face.bbox[1]) <= face.bbox[2] / 2);
    const vector = real ? await seam.embed(png, real) : null;
    // A household member who enrolled their face is already named by it.
    if (vector && !looksEnrolled(vector, enrolled)) candidates.push({ face: seenBefore(robotCompanionOf(deviceId)?.id ?? null, vector).id, rank, total });
  }
  if (candidates.length) applyLink(noteMouth(deviceId, candidates));
}

/** Name the face of a finished voice-face link. */
export function applyLink(link: { voice: string; face: string } | null): void {
  if (link) nameUnnamedFace(link.face, link.voice);
}

// The turn path reaches these seams through lib/robotVision.ts alone; loading this module installs them.
setFaceHooks({ enrolled: enrolledFaces, remembers: remembersUnnamed, describes: describesFaces, recognize: recognizeFaces, stillNameable, speaking: speakingFrame });