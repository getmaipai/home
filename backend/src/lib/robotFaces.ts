// ROBOT-FACE-NAMING (owner-approved 2026-12-13, RULES.md "Robot vision"): a robot's camera picture can carry names. The hub matches the
// faces in that picture against the face prints the household consented to, and keeps only the names it matched, in this process's
// memory, for as long as the scene they came from lasts. Recognition only names: it never raises an age band, opens memory or authorizes
// an action. Nothing here writes the picture or the vectors to disk, logs them, stores them or returns them through a route.
import { inArray } from "drizzle-orm";
import sharp from "sharp";
import { db } from "@/db";
import { people } from "@/db/schema";
import { listPrintsForSync, type VisionWatchLevel } from "@/lib/biometricPrints";
import { detectFaces, embedFace, faceCosine, type Face } from "@/lib/pictures/likeness/faces";
import { getDeviceSettingValue } from "@/lib/settings";

/** A face counts as this person once its vector is at least this close to one of that person's prints. */
export const FACE_MATCH_THRESHOLD = 0.4;
/** Recognition runs again on a changed picture, or on the same picture once this much time has passed since the last result. */
export const FACE_RECOGNITION_STALE_MS = 30_000;

/** What one picture gave: the names Home may use for the people in it, and how many faces it did not match. */
export interface FaceRecognition {
  names: string[];
  unknown: number;
}

const WATCH_RANK: Record<VisionWatchLevel, number> = { off: 0, presence: 1, identify: 2 };

/** The stricter of a person's own watch level and the robot's camera watch level decides whether a face may be named. */
export function effectiveWatchLevel(person: VisionWatchLevel, device: VisionWatchLevel): VisionWatchLevel {
  return WATCH_RANK[person] <= WATCH_RANK[device] ? person : device;
}

/** This robot's own `robot.camera.watch_level`, read the way every other device setting is read. */
export function robotCameraWatchLevel(deviceId: string): VisionWatchLevel {
  const value = getDeviceSettingValue(deviceId, "robot.camera.watch_level");
  return value === "off" || value === "presence" || value === "identify" ? value : "identify";
}

/** One enrolled face print with the name it belongs to. */
export interface EnrolledFace {
  personId: string;
  name: string;
  /** That person's own watch level, always identify here: anyone else has no print to match against. */
  watch: VisionWatchLevel;
  embedding: Float32Array;
}

/** Every live face print of a person set to identify. An empty list means recognition never runs and no model loads. */
export function enrolledFaces(deviceId: string): EnrolledFace[] {
  const prints = listPrintsForSync().filter((print) => print.modality === "face" && print.vision_watch === "identify");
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

/** The best-matching enrolled person for one face, or null when nothing reached the threshold. Ties go to the first print seen. */
function bestMatch(vector: Float32Array, enrolled: EnrolledFace[]): { name: string; score: number } | null {
  let best: { name: string; score: number } | null = null;
  for (const entry of enrolled) {
    const score = faceCosine(vector, entry.embedding);
    if (score >= FACE_MATCH_THRESHOLD && (best === null || score > best.score)) best = { name: entry.name, score };
  }
  return best;
}

/** Match the faces in one picture against the enrolled prints. Each face takes its best match, a person is named once however many
 * faces of theirs are in the picture, and every face that reached nobody is counted as unknown. A picture the models cannot read is
 * simply nothing recognized. */
export async function recognizeFaces(jpeg: Uint8Array, deviceId: string): Promise<FaceRecognition> {
  const enrolled = enrolledFaces(deviceId);
  if (!enrolled.length) return { names: [], unknown: 0 };
  // The stricter of the person's level and the robot's own camera level decides. A robot not set to identify names nobody, and its
  // faces are counted as unrecognized rather than guessed at.
  const device = robotCameraWatchLevel(deviceId);
  const naming = enrolled.filter((entry) => effectiveWatchLevel(entry.watch, device) === "identify");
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
  const names: string[] = [];
  let unknown = 0;
  for (const face of detected) {
    let vector: Float32Array | null = null;
    try {
      vector = await seam.embed(png, face);
    } catch {
      vector = null;
    }
    const match = vector === null ? null : bestMatch(vector, naming);
    if (match === null) unknown++;
    else if (!names.includes(match.name)) names.push(match.name);
  }
  return { names, unknown };
}