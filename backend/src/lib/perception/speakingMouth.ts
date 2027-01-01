// PERCEPT-50/58 (rules I12 and I13): a voice is linked to a face only when that face is seen speaking it. While somebody talks the robot
// sends a few pictures; a face counts as speaking when its mouth changes clearly more than its eyes do. With several faces in view, the
// direction the voice came from must also point at that face.
// What is kept is two tiny grey patches and the link evidence, in this process's memory only. No picture is stored.
import sharp from "sharp";
import type { Face } from "@/lib/pictures/likeness/faces";
import { linkedFace, newLinkState, observeSpeech, type LinkState } from "@/lib/perception/linkVoiceFace";

/** Frames older than this say nothing about who is talking now. */
const WINDOW_MS = 4_000;
/** A voice heard this far from the moving mouth is the same moment. */
const JOIN_MS = 8_000;
const REUSE_MS = 4_000;
const SIDE = 32;
/** Smallest mean change (of 255) that is a mouth moving, and how much more than the eyes it has to move. */
const MOUTH_MIN = 6;
const OVER_EYES = 2;

type Patches = { at: number; mouth: Buffer; eyes: Buffer };
/** A face that was seen speaking: its id, how many faces were in view, and its place among them from the robot's left. */
export type SpeakingCandidate = { face: string; rank: number; total: number };
/** Where the voice came from among the faces the robot saw, counted from its left. */
export type VoicePlace = { rank: number; total: number };
type Track = { cx: number; cy: number; held: Patches[] };
type Spoke = { at: number; candidates: SpeakingCandidate[] };
type Heard = { at: number; voice: string; bearing?: "agrees" | "disagrees"; place?: VoicePlace };

const frames = new Map<string, Track[]>();
const spoke = new Map<string, Spoke>();
const heard = new Map<string, Heard>();
/** When each robot last used a sighting: the same moment of talking never counts twice. */
const used = new Map<string, number>();
let links: LinkState = newLinkState();

async function patch(jpeg: Uint8Array, cx: number, cy: number, w: number, h: number): Promise<Buffer | null> {
  const meta = await sharp(jpeg).metadata();
  const left = Math.max(0, Math.round(cx - w / 2));
  const top = Math.max(0, Math.round(cy - h / 2));
  const width = Math.min((meta.width ?? 0) - left, Math.round(w));
  const height = Math.min((meta.height ?? 0) - top, Math.round(h));
  if (width < 4 || height < 4) return null;
  return sharp(jpeg).extract({ left, top, width, height }).resize(SIDE, SIDE, { fit: "fill" }).greyscale().raw().toBuffer();
}

async function patchesOf(jpeg: Uint8Array, face: Face, at: number): Promise<Patches | null> {
  const gap = Math.hypot(face.leftMouth[0] - face.rightMouth[0], face.leftMouth[1] - face.rightMouth[1]);
  const eyeGap = Math.hypot(face.leftEye[0] - face.rightEye[0], face.leftEye[1] - face.rightEye[1]);
  const mouth = await patch(jpeg, (face.leftMouth[0] + face.rightMouth[0]) / 2, (face.leftMouth[1] + face.rightMouth[1]) / 2 + gap * 0.15, gap * 1.3, gap * 0.9);
  const eyes = await patch(jpeg, (face.leftEye[0] + face.rightEye[0]) / 2, (face.leftEye[1] + face.rightEye[1]) / 2, eyeGap * 1.5, eyeGap * 0.6);
  return mouth && eyes ? { at, mouth, eyes } : null;
}

const change = (a: Buffer, b: Buffer): number => a.reduce((sum, value, i) => sum + Math.abs(value - b[i]!), 0) / a.length;

/** Take one picture sent while somebody was talking. Answers each face in view whose mouth has been moving, with its place from the left. */
export async function speakingFaces(deviceId: string, faces: Face[], jpeg: Uint8Array, now = Date.now()): Promise<Array<{ face: Face; rank: number; total: number }>> {
  const before = [...(frames.get(deviceId) ?? [])];
  const tracks: Track[] = [];
  const moving: Array<{ face: Face; rank: number; total: number }> = [];
  // Image left is the robot's left, so this order matches the robot's own bearings from positive to negative.
  const ordered = [...faces].sort((a, b) => a.bbox[0] - b.bbox[0]);
  for (const [rank, face] of ordered.entries()) {
    const current = await patchesOf(jpeg, face, now);
    if (!current) continue;
    const [x, y, w, h] = face.bbox;
    const cx = x + w / 2;
    const cy = y + h / 2;
    const match = before.findIndex((track) => Math.hypot(track.cx - cx, track.cy - cy) <= w / 2);
    const held = match < 0 ? [] : before.splice(match, 1)[0]!.held.filter((frame) => now - frame.at <= WINDOW_MS).slice(-5);
    tracks.push({ cx, cy, held: [...held, current] });
    const moved = held.some((frame) => {
      const mouth = change(frame.mouth, current.mouth);
      return mouth >= MOUTH_MIN && mouth >= OVER_EYES * change(frame.eyes, current.eyes);
    });
    if (moved) moving.push({ face, rank, total: ordered.length });
  }
  frames.set(deviceId, tracks);
  return moving;
}

/** The one moving face the voice can belong to. Alone in view it needs nothing more; among others the voice's direction must point at it. */
function pick(candidates: SpeakingCandidate[], place: VoicePlace | undefined): SpeakingCandidate | null {
  if (candidates.length === 1 && candidates[0]!.total === 1) return candidates[0]!;
  if (!place) return null;
  return candidates.find((candidate) => candidate.total === place.total && candidate.rank === place.rank) ?? null;
}

/** The evidence is complete when the moving mouth and the voice fall together; each pair counts once. */
function join(deviceId: string): { voice: string; face: string } | null {
  const seen = spoke.get(deviceId);
  const said = heard.get(deviceId);
  if (!seen || !said || Math.abs(seen.at - said.at) > JOIN_MS) return null;
  heard.delete(deviceId);
  spoke.delete(deviceId);
  const chosen = pick(seen.candidates, said.place);
  if (!chosen) return null;
  used.set(deviceId, Date.now());
  // Picked out of several by direction, the direction has agreed.
  const bearing = chosen.total > 1 ? "agrees" as const : said.bearing;
  links = observeSpeech(links, { voice: said.voice, speakingFaces: [chosen.face], source: "room", ...(bearing ? { bearing } : {}) });
  const face = linkedFace(links, said.voice);
  return face ? { voice: said.voice, face } : null;
}

/** These faces were seen speaking (a single id is the one face in view). Answers a finished link when there is one. */
export function noteMouth(deviceId: string, face: string | SpeakingCandidate[], now = Date.now()): { voice: string; face: string } | null {
  if (now - (used.get(deviceId) ?? 0) < REUSE_MS) return null;
  spoke.set(deviceId, { at: now, candidates: typeof face === "string" ? [{ face, rank: 0, total: 1 }] : face });
  return join(deviceId);
}

/** This person's voice was heard in the room, with whether its direction agreed with a face. Answers a finished link when there is one. */
export function noteVoice(deviceId: string, voice: string, bearing?: "agrees" | "disagrees", place?: VoicePlace, now = Date.now()): { voice: string; face: string } | null {
  heard.set(deviceId, { at: now, voice, ...(bearing ? { bearing } : {}), ...(place ? { place } : {}) });
  return join(deviceId);
}
