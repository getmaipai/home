// PERCEPT-50/58 (rules I12 and I13): a voice is linked to a face only when that face is seen speaking it. While somebody talks the robot
// sends a few pictures; a face counts as speaking when it is the only one in view and its mouth changes clearly more than its eyes do.
// What is kept is two tiny grey patches and the link evidence, in this process's memory only. No picture is stored.
import sharp from "sharp";
import { detectFaces, type Face } from "@/lib/pictures/likeness/faces";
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
type Spoke = { at: number; face: string };
type Heard = { at: number; voice: string; bearing?: "agrees" | "disagrees" };

const frames = new Map<string, Patches[]>();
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

/** Take one picture sent while somebody was talking. Answers the only face in view when its mouth has been moving, else null. */
export async function speakingFace(deviceId: string, jpeg: Uint8Array, now = Date.now()): Promise<Face | null> {
  const found = await detectFaces(new Uint8Array(await sharp(jpeg).png().toBuffer()));
  // Two faces, or none, is no evidence, and whatever was held no longer describes one person.
  if (!found.ok || found.value.length !== 1) {
    frames.delete(deviceId);
    return null;
  }
  const face = found.value[0]!;
  const current = await patchesOf(jpeg, face, now);
  if (!current) return null;
  const held = (frames.get(deviceId) ?? []).filter((frame) => now - frame.at <= WINDOW_MS).slice(-5);
  frames.set(deviceId, [...held, current]);
  const moved = held.some((frame) => {
    const mouth = change(frame.mouth, current.mouth);
    return mouth >= MOUTH_MIN && mouth >= OVER_EYES * change(frame.eyes, current.eyes);
  });
  return moved ? face : null;
}

/** The evidence is complete when the moving mouth and the voice fall together; each pair counts once. */
function join(deviceId: string): { voice: string; face: string } | null {
  const seen = spoke.get(deviceId);
  const said = heard.get(deviceId);
  if (!seen || !said || Math.abs(seen.at - said.at) > JOIN_MS) return null;
  heard.delete(deviceId);
  spoke.delete(deviceId);
  used.set(deviceId, Date.now());
  links = observeSpeech(links, { voice: said.voice, speakingFaces: [seen.face], source: "room", ...(said.bearing ? { bearing: said.bearing } : {}) });
  const face = linkedFace(links, said.voice);
  return face ? { voice: said.voice, face } : null;
}

/** The face with this id was seen speaking. Answers a finished link when there is one. */
export function noteMouth(deviceId: string, face: string, now = Date.now()): { voice: string; face: string } | null {
  if (now - (used.get(deviceId) ?? 0) < REUSE_MS) return null;
  spoke.set(deviceId, { at: now, face });
  return join(deviceId);
}

/** This person's voice was heard in the room, with whether its direction agreed with a face. Answers a finished link when there is one. */
export function noteVoice(deviceId: string, voice: string, bearing?: "agrees" | "disagrees", now = Date.now()): { voice: string; face: string } | null {
  heard.set(deviceId, { at: now, voice, ...(bearing ? { bearing } : {}) });
  return join(deviceId);
}
