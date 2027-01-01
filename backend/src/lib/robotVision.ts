// ROBOT-VISION-01 (owner's ruling, 2026-10-21, docs/design/robot-vision-2026-10-21.md): a robot with its camera on keeps a short,
// expiring idea of what is around it. The robot posts a picture; the Stack's Look names what is in it and the Stack's vision role
// describes it in two or three plain sentences; the picture is dropped the moment that finishes; only the words are kept, in this
// process's memory, for a minute or two.
//
// The data rules (RULES.md, "Robot vision"): a picture and its description are never written to disk, never put in a stored turn,
// memory, the library, a backup, a log or a stat, never returned by any route, never shown to another person; there is no
// history, only the one latest description per robot, and it expires. Nothing here reads, writes or logs the picture's bytes
// beyond handing them once to the local chat engine through Home's own Stack client (docs/PRIVACY.md).
import { robotMuted } from "@/lib/robotQuiet";
import { noteFacePassMs } from "@/lib/faceTiming";
import type { AnswerScope } from "@/lib/answerScope";
import { MORE_VISIBLE_LINE } from "@/lib/answerScope";

/** The model sizes its own answer to a question about being seen; code does not read the question. */
const BRIEF_SEEN_LINE = "For a yes-or-no about being seen, answer briefly; at most one detail.";
import { attributesFor, forgetAttributes } from "@/lib/perception/personAttributes";
import { complete, type LlmImagePart, type LlmMessage } from "@/lib/llm";
import { chatModelReadsPictures } from "@/lib/chatPictures";
import { getDeviceSettingValue, getHouseholdSettingValue } from "@/lib/settings";
import { activeTurnCount } from "@/lib/turnActivity";
import { getStackClient } from "@/lib/stackEngine";
import { ROBOT_VISION_KEY } from "@/settings/robotVisionKeys";
import { maskPictured } from "@/lib/picturedRegions";
import { activeTask } from "@/lib/perception/taskSession";
import { onScene, onTaskFrame } from "@/lib/perception/watchTask";
import { onFocusLook } from "@/lib/perception/focusPhone";
import { relationPhrases } from "@/lib/perception/relationRecall";
import { backgroundLine, readSceneWords, SCENE_QUESTION, SCENE_SYSTEM, wholeScene, type SceneWords } from "@/lib/sceneWords";
import { labelSharedLook } from "@/lib/perception/sharedLook";
export { cleanCaption } from "@/lib/sceneWords";
import type { LookResult } from "@maipai/spec/gen/ts/look-result.js";

export type RobotVisionMode = "continual" | "on_demand" | "none";
export type Brightness = "dark" | "dim" | "bright" | "unknown";

/** How long one description may be used. Continual mode refreshes it well inside this. */
export const SCENE_TTL_MS = 90_000;
/** One picture per robot at most this often; the robot's cadence is slower, this is the hub's own floor. */
export const MIN_FRAME_INTERVAL_MS = 300;
/** ROBOT-VISION-BUSY-01: the background look is the lowest priority (chat, then pictures, then video, then the rest), so it is rare. */
/** Four seconds is the hub scene cadence decision for cost and fewer pictures leaving the robot. HUM-10's two sightings in 90 seconds and speaking-frame bypass rely on it; fast reactions stay on the robot. */
export const SCENE_FRAME_INTERVAL_MS = 4_000;
/** A changed scene gets a new description at most this often, so a moving room does not spend a model call every frame. */
export const RECAPTION_MIN_GAP_MS = 10_000;
/** A description older than this is remade on the next accepted frame, whatever the scene looks like. */
export const CAPTION_STALE_MS = 30_000;
export const MAX_FRAME_BYTES = 512 * 1024;
export function robotVisionMode(deviceId: string): RobotVisionMode {
  if (robotMuted(deviceId)) return "none"; // a muted robot's pictures are not taken
  const value = getDeviceSettingValue(deviceId, ROBOT_VISION_KEY);
  return value === "on_demand" || value === "none" ? value : "continual";
}

/** ROBOT-LOOK-NOW-01: whether this robot's turn may be offered `look_now`: robots are on and its camera is not off. */
export function lookNowAllowed(deviceId: string): boolean {
  return getHouseholdSettingValue("home.robots.enabled") !== false && robotVisionMode(deviceId) !== "none";
}

export interface RobotScene {
  /** The whole description, main part first. Never a name; never an identity. */
  caption: string;
  /** The same description in its two parts (lib/sceneWords.ts), which is how a turn reads it. */
  words: SceneWords;
  /** How many faces the robot's own detector counted in the same frame (a number the robot sends; the picture is not counted here). */
  people: number | null;
  brightness: Brightness;
  at: number;
  /** When the description was written. A background look may reuse an earlier description, so this can be older than `at`. Null with no description. */
  captionAt: number | null;
  expiresAt: number;
  /** LOOK-01: what the Stack's Look found in the latest picture, kept in this process's memory only and never returned by a route. */
  look?: SceneLook;
  /** ROBOT-FACE-NAMING: the names matched from enrolled face prints, kept in this process's memory only and gone with the scene. */
  faces?: SceneFaces;
}

/** Who the hub recognized in one picture, and how many faces it did not match. Names only: nothing here changes an age band, opens
 * memory or authorizes anything. Each name keeps its person id, so the context line can drop anyone whose print is gone later. */
export interface SceneFaces {
  names: Array<{ personId: string; name: string }>;
  unknown: number;
  seenBefore?: number;
  at: number;
}

/** A person's own watch level for robot vision. Declared here so the picture path carries no database module before the face hooks
 * are installed. */
export type FaceWatchLevel = "off" | "presence" | "identify";

/** One enrolled face print with the name it belongs to. */
export interface EnrolledFace {
  personId: string;
  name: string;
  /** That person's own watch level. */
  watch: FaceWatchLevel;
  embedding: Float32Array;
}

/** What one picture gave: the people Home may name by their own enrolled print, and how many faces it did not match. */
export interface FaceRecognition {
  names: Array<{ personId: string; name: string }>;
  unknown: number;
  /** How many of the faces that matched nobody were already met before. Only present when robot.perception.seen_before is on. */
  seenBefore?: number;
}

/** Recognition runs again on a changed picture, or on the same picture once this much time has passed since the last result. */
export const FACE_RECOGNITION_STALE_MS = 30_000;

/** The face-recognition seams, installed by lib/robotFaces.ts at module load. With no hooks set, no faces are recognized. */
export interface FaceHooks {
  /** Every live face print of every enrolled person, each with the name it belongs to. An empty list means recognition never runs. */
  enrolled(deviceId: string): EnrolledFace[];
  /** True when this robot also remembers unnamed faces (rule I13), so matching runs even with nobody enrolled. */
  remembers(deviceId: string): boolean;
  /** HUM-54: appearance guesses are on for this robot. */
  describes?(deviceId: string): boolean;
  /** Match the faces in one picture against the enrolled prints. */
  recognize(jpeg: Uint8Array, deviceId: string): Promise<FaceRecognition>;
  /** True while this person may still be named: their print is live, they are not deleted, and they are not now off. */
  stillNameable(personId: string): boolean;
  /** One picture sent while somebody was talking (PERCEPT-50). */
  speaking(jpeg: Uint8Array, deviceId: string): Promise<void>;
}

let faceHooks: FaceHooks | null = null;

/** Install the face-recognition seams. Called once by lib/robotFaces.ts when that module loads. */
export function setFaceHooks(hooks: FaceHooks): void {
  faceHooks = hooks;
}

/** One kind of thing the robot has seen, with the details a detailed look gave it. Lives at most SCENE_TTL_MS after it was last seen. */
export interface SeenObject {
  label: string;
  count: number;
  /** Stack-provided normalized xywh box, when present. */
  box?: [number, number, number, number];
  colour?: string;
  kind?: string;
  make?: string;
  model?: string;
  uncertain: boolean;
  lastSeen: number;
}

export interface SceneLook {
  objects: SeenObject[];
  tags: string[];
  colours: string[];
  roomType?: string;
  light: Brightness;
}

const scenes = new Map<string, RobotScene>();
const lastFrameAt = new Map<string, number>();
const lastSceneFrameAt = new Map<string, number>();
/** HUM-86: a shared look is paced on its own clock, so it is not refused for the scene picture sent a moment before (and does not delay the next one). */
const lastSharedLookAt = new Map<string, number>();
/** What the last description of this robot said, when it was made, and what the picture behind it held. */
interface LastDescription {
  words: SceneWords;
  at: number;
  signature: string;
  people: number | null;
}
const lastDescription = new Map<string, LastDescription>();
/** When this robot's faces were last matched, and what the picture behind that match held. */
interface LastRecognition {
  at: number;
  signature: string;
}
const lastRecognition = new Map<string, LastRecognition>();
/** Robots with a picture being described right now. */
const captioning = new Set<string>();
/** The look in flight per robot: its promise settles when that picture has been described and kept. A robot turn waits on it, so the
 * answer comes from the picture being taken now and not from one a minute old. */
const looksInFlight = new Map<string, Promise<void>>();

/** Wait for the look this robot has in flight, up to maxMs, and give up quietly after that. With no look running it resolves at once.
 * Nothing here reads the picture: only the words it leaves behind are waited for. */
/** With no spoken question to compare against, a picture older than this is not used. */
export const FRESH_PICTURE_MS = 10_000;
/** When each robot was last asked for the picture that goes with a question. */
const askedAt = new Map<string, number>();
/** Device turns that actively asked the body to search; cleared with the scene when its session resets. */
const soughtAt = new Map<string, number>();
export function markRobotSeek(deviceId: string, now = Date.now()): void { soughtAt.set(deviceId, now); }
export function robotSeekContextLine(deviceId: string, now = Date.now()): string | null {
  const sought = soughtAt.get(deviceId);
  if (sought === undefined || now - sought > SCENE_TTL_MS) return null;
  soughtAt.delete(deviceId);
  const scene = sceneFor(deviceId, now);
  if (!scene || scene.at < sought) return "The robot turned and searched after the question, but no fresh camera view arrived. Say you looked but could not confirm what is there.";
  return "The robot turned and searched after the question. Answer from this fresh camera view; if the requested person, animal, or object is not shown, say you looked and could not find it.";
}

/** The person finished asking: the answer is built from a picture taken from now on. False when this robot does not look. */
export function askForPicture(deviceId: string, now = Date.now()): boolean {
  if (robotVisionMode(deviceId) === "none") return false;
  askedAt.set(deviceId, now);
  return true;
}

/** ROBOT-LOOK-NOW-01: the turn no longer waits, so the picture that goes with a question has to be accepted while the turn runs. Only
 * until it has arrived, and only for as long as look_now would wait: after that a background look is dropped as busy again. */
function wantsPicture(deviceId: string, now: number): boolean {
  if (wanted.has(deviceId)) return true;
  const asked = askedAt.get(deviceId);
  return asked !== undefined && now - asked <= LOOK_NOW_WAIT_MS && !usable(deviceId, sceneFor(deviceId, now), now);
}

/** The one rule for a robot's answer: the picture, and what is said about it, are from after the question. */
function usable(deviceId: string, scene: RobotScene | null, now: number): boolean {
  if (!scene) return false;
  const asked = askedAt.get(deviceId);
  if (asked === undefined) return now - scene.at <= FRESH_PICTURE_MS;
  return scene.at >= asked && (scene.captionAt === null || scene.captionAt >= asked);
}
/** A robot that sent no picture for this long is not about to send one, so a turn does not wait for it. */
const SENDING_MS = 5 * 60_000;
/** Robots whose turn is waiting for a new picture: their background picture is taken now instead of being refused as busy. */
const wanted = new Set<string>();

/** Waits for the picture that goes with the question. */
export async function waitForFreshLook(deviceId: string, maxMs = 8_000): Promise<void> {
  const fresh = () => usable(deviceId, sceneFor(deviceId), Date.now());
  const lastSent = Math.max(lastSceneFrameAt.get(deviceId) ?? 0, lastFrameAt.get(deviceId) ?? 0);
  if (robotVisionMode(deviceId) === "none" || Date.now() - lastSent > SENDING_MS) return waitForLook(deviceId);
  const until = Date.now() + maxMs;
  wanted.add(deviceId);
  try {
    while (!fresh() && Date.now() < until) await new Promise((resolve) => setTimeout(resolve, 100));
  } finally {
    wanted.delete(deviceId);
  }
  await waitForLook(deviceId);
}

export function waitForLook(deviceId: string, maxMs = 4_000): Promise<void> {
  const running = looksInFlight.get(deviceId);
  if (!running) return Promise.resolve();
  return new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, maxMs);
    (timer as { unref?: () => void }).unref?.();
    void running.then(() => { clearTimeout(timer); resolve(); });
  });
}


/** The Stack's Look capability, as Home calls it: a picture in, a LookResult out, null when it cannot look right now. "detailed" crops each
 * object it found (never a person) and describes it; the crops stay inside that call. The picture is not kept by the caller. */
export type LookFn = (bytes: Uint8Array, detail: "fast" | "detailed", source: string) => Promise<LookResult | null>;
let lookForTests: LookFn | null = null;
/** Test seam: a Look without a Stack. */
export function __setLookForTests(fn: LookFn | null): void {
  lookForTests = fn;
}

/** A background look is droppable: a slow Stack costs the robot this one look, not a stuck request. The Stack's first look starts its
 * worker and can take longer than the old 8 s budget, so one look may run up to 20 s. */
const LOOK_TIMEOUT_MS = 20_000;

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const text = (value: unknown, max: number): string | null => (typeof value === "string" && value.trim() ? value.trim().slice(0, max) : null);

/** Read the Stack's reply into a LookResult. Read, not trusted: only the fields Home keeps, bounded, and an object the Stack marks stale
 * (a track it remembered from an earlier picture) is left out, because Home keeps its own 90 seconds and must not extend the Stack's. */
export function readStackLook(raw: unknown): LookResult | null {
  if (!isRecord(raw) || !Array.isArray(raw.objects) || !isRecord(raw.scene)) return null;
  const objects: LookResult["objects"] = [];
  for (const entry of raw.objects.slice(0, 64)) {
    if (!isRecord(entry) || entry.stale === true) continue;
    const label = text(entry.label, 64);
    if (!label) continue;
    const attributes: Record<string, string> = {};
    if (isRecord(entry.attributes)) {
      for (const key of ["colour", "kind", "make", "model"] as const) {
        const value = text(entry.attributes[key], 64);
        if (value) attributes[key] = value;
      }
    }
    objects.push({
      label,
      count: typeof entry.count === "number" && entry.count >= 1 ? Math.floor(entry.count) : 1,
      score: typeof entry.score === "number" ? Math.min(1, Math.max(0, entry.score)) : 0,
      uncertain: entry.uncertain === true,
      ...(Array.isArray(entry.box) && entry.box.length === 4 && entry.box.every((n) => typeof n === "number" && Number.isFinite(n) && n >= 0 && n <= 1)
        ? { box: entry.box as [number, number, number, number] } : {}),
      ...(Object.keys(attributes).length ? { attributes } : {}),
    });
  }
  const light = raw.scene.light === "dark" || raw.scene.light === "dim" || raw.scene.light === "bright" ? raw.scene.light : null;
  if (light === null) return null;
  const tags = (Array.isArray(raw.scene.tags) ? raw.scene.tags : []).flatMap((tag) => {
    if (!isRecord(tag)) return [];
    const label = text(tag.label, 64);
    return label ? [{ label, score: typeof tag.score === "number" ? Math.min(1, Math.max(0, tag.score)) : 0 }] : [];
  }).slice(0, 64);
  const colours = (Array.isArray(raw.scene.colours) ? raw.scene.colours : []).flatMap((colour) => text(colour, 32) ?? []).slice(0, 8);
  const roomType = text(raw.scene.room_type, 64);
  const cost = isRecord(raw.cost) && typeof raw.cost.ms === "number" ? raw.cost.ms : 0;
  return { objects, scene: { light, tags, ...(roomType ? { room_type: roomType } : {}), colours }, cost: { ms: cost, tier: raw.cost && isRecord(raw.cost) && raw.cost.tier === "detailed" ? "detailed" : "fast" } };
}

/** Ask the Stack's Look about one picture, with no language model on the fast tier. Any refusal or failure (the Look part not installed,
 * detail not built yet, too many looks, no memory, a timeout) is a plain null: the caller falls back to the caption. Nothing is logged;
 * a failure's text is never kept because it may carry the Stack's own words about the picture. */
async function lookViaStack(bytes: Uint8Array, detail: "fast" | "detailed", source: string): Promise<LookResult | null> {
  if (lookForTests) return lookForTests(bytes, detail, source);
  try {
    const form = new FormData();
    form.set("image", new Blob([bytes], { type: "image/jpeg" }), "camera.jpg");
    form.set("source", source);
    form.set("detail", detail);
    return readStackLook(await getStackClient().look(form, { signal: AbortSignal.timeout(LOOK_TIMEOUT_MS) }));
  } catch {
    return null;
  }
}

const MAX_SEEN_OBJECTS = 24;
const PERSON_LABEL = "person";

/** Fold a new look into what the robot already knows. A kind of thing seen again is refreshed (its count follows the new picture, its
 * details are kept unless the new look brings some); a kind not in this picture stays until SCENE_TTL_MS after it was last seen. Details
 * are never kept for a person. */
export function mergeLook(previous: SceneLook | undefined, result: LookResult, now: number): SceneLook {
  const kept = new Map<string, SeenObject>();
  // A person never carries over: the count comes from the newest picture alone, so someone who left the room is gone from the line.
  for (const old of previous?.objects ?? []) if (now - old.lastSeen < SCENE_TTL_MS && old.label !== PERSON_LABEL) kept.set(old.label, old);
  for (const found of result.objects) {
    const before = kept.get(found.label);
    const details = found.label === PERSON_LABEL ? {} : (found.attributes ?? {});
    kept.set(found.label, {
      label: found.label,
      count: found.count,
      ...(Array.isArray(found.box) && found.box.length === 4 && found.box.every((n) => Number.isFinite(n) && n >= 0 && n <= 1)
        ? { box: found.box as [number, number, number, number] } : {}),
      ...(details.colour ?? before?.colour ? { colour: details.colour ?? before?.colour } : {}),
      ...(details.kind ?? before?.kind ? { kind: details.kind ?? before?.kind } : {}),
      ...(details.make ?? before?.make ? { make: details.make ?? before?.make } : {}),
      ...(details.model ?? before?.model ? { model: details.model ?? before?.model } : {}),
      uncertain: found.uncertain,
      lastSeen: now,
    });
  }
  const objects = [...kept.values()].sort((a, b) => b.lastSeen - a.lastSeen || b.count - a.count).slice(0, MAX_SEEN_OBJECTS);
  return {
    objects,
    tags: result.scene.tags.slice().sort((a, b) => b.score - a.score).map((tag) => tag.label),
    colours: result.scene.colours ?? [],
    ...(result.scene.room_type ? { roomType: result.scene.room_type } : {}),
    light: result.scene.light,
  };
}

/** True when a kind of thing has not been seen for SCENE_TTL_MS or more. */
function stillSeen(object: SeenObject, now: number): boolean {
  return now - object.lastSeen < SCENE_TTL_MS;
}

/** When each robot's pictures were last thrown away. A look started before that is not kept. */
const forgottenAt = new Map<string, number>();

/** A new conversation starts with no picture: nothing seen before it, by whoever was there then, is ever part of an answer. */
export function forgetScene(deviceId: string, now = Date.now()): void {
  forgottenAt.set(deviceId, now);
  askedAt.delete(deviceId);
  scenes.delete(deviceId);
  lastDescription.delete(deviceId);
  lastRecognition.delete(deviceId);
  forgetAttributes(deviceId);
}

/** The latest description for this robot, or null when there is none or it has expired. An expired one is deleted on the way. */
export function sceneFor(deviceId: string, now = Date.now()): RobotScene | null {
  const scene = scenes.get(deviceId);
  if (!scene) return null;
  if (scene.expiresAt <= now) {
    scenes.delete(deviceId);
    return null;
  }
  if (scene.look) scene.look = { ...scene.look, objects: scene.look.objects.filter((object) => stillSeen(object, now)) };
  return scene;
}


/** What each robot saw earlier: its own sentences (they name nobody), in this process's memory only, gone on restart. */
export const HISTORY_MS = 60 * 60_000;
const HISTORY_GAP_MS = 60_000; // one entry a minute at most, and nothing this new counts as earlier
const HISTORY_KEPT = 30;
const HISTORY_TOLD = 6;
const history = new Map<string, { at: number; text: string }[]>();

export function noteHistory(deviceId: string, text: string, now = Date.now()): void {
  const entries = (history.get(deviceId) ?? []).filter((entry) => now - entry.at < HISTORY_MS);
  const last = entries.at(-1);
  if (text && (!last || (last.text !== text && now - last.at >= HISTORY_GAP_MS))) entries.push({ at: now, text });
  history.set(deviceId, entries.slice(-HISTORY_KEPT));
}

/** A separate line from the current look, so an earlier view is never read as something in front of the robot now. */
export function historyLine(deviceId: string, now = Date.now()): string | null {
  if (robotVisionMode(deviceId) === "none") {
    history.delete(deviceId);
    return null;
  }
  const earlier = (history.get(deviceId) ?? []).filter((entry) => now - entry.at >= HISTORY_GAP_MS && now - entry.at < HISTORY_MS);
  if (!earlier.length) return null;
  const told = earlier.slice(-HISTORY_TOLD).map((entry) => `${Math.round((now - entry.at) / 60_000)} minutes ago: ${entry.text}`);
  return `Earlier views, not what you see now. Use them only when asked about earlier or what has been happening.\n${told.join("\n")}`;
}

/** Expired descriptions leave memory on a timer even if nobody asks for them. */
const sweeper = setInterval(() => {
  const now = Date.now();
  for (const [id, scene] of scenes) if (scene.expiresAt <= now) scenes.delete(id);
  for (const [id, entries] of history) if (now - (entries.at(-1)?.at ?? 0) >= HISTORY_MS || robotVisionMode(id) === "none") history.delete(id);
  for (const [id, at] of lastFrameAt) if (now - at > 10 * 60_000) lastFrameAt.delete(id);
  for (const [id, at] of lastSceneFrameAt) if (now - at > 10 * 60_000) lastSceneFrameAt.delete(id);
  for (const [id, at] of lastSharedLookAt) if (now - at > 10 * 60_000) lastSharedLookAt.delete(id);
}, 30_000);
(sweeper as { unref?: () => void }).unref?.();

export function __resetRobotVisionForTests(): void {
  scenes.clear();
  lastFrameAt.clear();
  lastSceneFrameAt.clear();
  lastSharedLookAt.clear();
  lastDescription.clear();
  lastRecognition.clear();
  forgottenAt.clear();
  history.clear();
  askedAt.clear();
  soughtAt.clear();
  captioning.clear();
  looksInFlight.clear();
}

/** The one latest description as a labelled line for that robot's turns, or null. It tells the model how old the picture is and what
 * it may and may not say about it. */
const OLD_PICTURE_S = 15; // older than this no longer says what is in front of the robot
/** What a robot turn is told when there is no picture at all. Without it the model answers "what do you see" from the conversation. */
export function noPictureLine(deviceId: string, now = Date.now()): string | null {
  const scene = sceneFor(deviceId, now);
  if (robotVisionMode(deviceId) === "none" || usable(deviceId, scene, now)) return null;
  return "You have no picture of the room right now. Call look_now to take one before you answer. If asked what you see, say you are still looking. Do not describe anything seen or said earlier as what is in front of you.";
}

/** ROBOT-LOOK-NOW-01: the one camera block a robot turn carries. It never waits: it hands over the last description that is still valid,
 * with its age, and says plainly when that description came before the question so the model calls look_now first. */
export function robotSceneBlock(deviceId: string, now = Date.now(), asked = false, scope: AnswerScope = "full", asker?: { id: string }): string | null {
  if (robotVisionMode(deviceId) === "none") return null;
  const scene = sceneFor(deviceId, now);
  if (!scene) return noPictureLine(deviceId, now);
  const line = sceneContextLine(deviceId, now, asked, scope, asker);
  if (!line) return null;
  if (usable(deviceId, scene, now)) return line;
  return `${line}\nThis description is from before the question was asked, so it is not what you see now. Call look_now before saying what is in front of you.`;
}

/** The longest a look_now call waits for its picture. */
export const LOOK_NOW_WAIT_MS = 8_000;
/** A robot may take ten seconds to finish a visual seek. */
export const VISUAL_SEEK_WAIT_MS = 12_000;
const slowLookListeners = new Map<string, (line: string) => void>();
/** The spoken path hears about a slow look_now here, so it can say the short line. Returns the unsubscribe. */
export function onSlowLook(deviceId: string, listener: (line: string) => void): () => void {
  slowLookListeners.set(deviceId, listener);
  return () => { if (slowLookListeners.get(deviceId) === listener) slowLookListeners.delete(deviceId); };
}
const presenceListeners = new Map<string, (present: boolean) => void>();
/** The spoken path hears whether a person is in each picture (rule R1: a yes or a no, nothing of the picture). Returns the unsubscribe. */
export function onPresence(deviceId: string, listener: (present: boolean) => void): () => void {
  presenceListeners.set(deviceId, listener);
  return () => { if (presenceListeners.get(deviceId) === listener) presenceListeners.delete(deviceId); };
}
export function notePresence(deviceId: string, present: boolean): void { presenceListeners.get(deviceId)?.(present); }
/** How long into a look_now wait the person hears one short line. */
export const LOOK_NOW_FILLER_MS = 1_000;
export const LOOK_NOW_FILLER_LINE = "Let me look.";
const NO_PICTURE_TEXT = "I have no picture of the room right now, so I am still looking.";

/** Runs one look_now call: waits for the picture that goes with the question, then hands back the fresh description. `onSlow`, when
 * given, is called once with the short spoken line after LOOK_NOW_FILLER_MS of waiting. Logs counts and milliseconds only. */
export async function runLookNow(deviceId: string, maxMs = LOOK_NOW_WAIT_MS, onSlow?: (line: string) => void): Promise<{ text: string; waitedMs: number }> {
  const started = Date.now();
  let spoke = false;
  const watch = setInterval(() => {
    if (!spoke && Date.now() - started >= LOOK_NOW_FILLER_MS) { spoke = true; onSlow?.(LOOK_NOW_FILLER_LINE); slowLookListeners.get(deviceId)?.(LOOK_NOW_FILLER_LINE); }
  }, 100);
  try {
    await waitForFreshLook(deviceId, maxMs);
  } finally {
    clearInterval(watch);
  }
  const waitedMs = Date.now() - started;
  const scene = sceneFor(deviceId);
  console.info(`[robot-vision] look_now wait_ms=${waitedMs} objects=${scene?.look?.objects.length ?? 0} people=${scene?.people ?? "unknown"} caption_chars=${scene?.caption.length ?? 0}`);
  // A picture from before the question is never handed back as the answer to "what do you see now".
  const text = usable(deviceId, scene, Date.now()) ? sceneContextLine(deviceId) : null;
  return { text: text ?? NO_PICTURE_TEXT, waitedMs };
}

/** A description this much older than its look is marked with its own age, so the model does not read it as what is happening now. */
const DESCRIPTION_LAG_MS = 5_000;

/** How old the newest look and its description are, for a robot turn's timing line. Numbers only. */
export function sceneTiming(deviceId: string, now = Date.now()): { lookAgeMs: number; descriptionAgeMs: number | null } | null {
  const scene = sceneFor(deviceId, now);
  if (!scene) return null;
  return { lookAgeMs: Math.max(0, now - scene.at), descriptionAgeMs: scene.captionAt === null ? null : Math.max(0, now - scene.captionAt) };
}

/** HUM-54 (rule R1): the guesses, worded as guesses and said only when asked. A recognized person is described by their name alone,
 * apart from a smile. */
function appearanceLine(deviceId: string, names: Array<{ personId: string; name: string }>, now: number): string {
  if (!faceHooks?.describes?.(deviceId)) {
    forgetAttributes(deviceId);
    return "";
  }
  const lines = Object.entries(attributesFor(deviceId, now)).flatMap(([key, guess]) => {
    const smiling = guess.expression === "smiling";
    if (!key.startsWith("unknown:")) {
      const known = names.find((person) => person.personId === key);
      return smiling && known ? [`${known.name} seems to be smiling.`] : [];
    }
    const spread = guess.age !== null && guess.age < 20 ? 6 : 8;
    const parts = [
      guess.gender ? `a ${guess.gender}` : null,
      guess.age !== null ? `around ${Math.max(0, Math.round(guess.age - spread))} to ${Math.round(guess.age + spread)}` : null,
      guess.race ? guess.race.replace("_", " ") : null,
    ].filter(Boolean);
    if (!parts.length && !smiling) return [];
    return [`One person not recognized ${parts.length ? `looks like ${parts.join(", ")}` : "seems to be there"}${smiling ? ", smiling" : ""}.`];
  });
  return lines.length ? `Guesses from appearance (say one only if the person asks about it, and call it a guess): ${lines.join(" ")}` : "";
}

export function sceneContextLine(deviceId: string, now = Date.now(), asked = false, scope: AnswerScope = "full", asker?: { id: string }): string | null {
  if (robotVisionMode(deviceId) === "none") return null;
  const scene = sceneFor(deviceId, now);
  if (!scene) return null;
  const seconds = Math.max(0, Math.round((now - scene.at) / 1000));
  // The robot's count is of faces its tracker found, so it misses a person turned away, too near or badly lit. A person the look found
  // in this newest picture is in view all the same: without this the line said "a person" and "you cannot see anyone" at once.
  const newestLook = scene.look ? Math.max(scene.at, ...scene.look.objects.map((object) => object.lastSeen)) : 0;
  const lookedPeople = scene.look?.objects.find((object) => object.label === PERSON_LABEL && object.lastSeen >= newestLook)?.count ?? 0;
  const inView = scene.people === null ? null : Math.max(scene.people, lookedPeople);
  const people = inView === null ? "unknown" : String(inView);
  const parts: string[] = [];
  // A reused description is older than the look it rides with: it is given its own age instead of passing as the newest picture.
  const describedMs = scene.captionAt === null ? 0 : now - scene.captionAt;
  const lagging = scene.captionAt !== null && scene.at - scene.captionAt >= DESCRIPTION_LAG_MS;
  const aged = (words: string) => words && lagging ? `Described ${Math.round(describedMs / 1000)} seconds ago, so it may no longer be true: ${words}` : words;
  let background: string | null = null;
  if (scope === "confirm") {
    // DETAIL-01: a yes-or-no about being seen carries who is in view and how old the look is, never the room, the objects or the clothes.
    parts.push(`Looked ${seconds} seconds ago (it may be out of date)`);
  } else {
    // RV5: the look leads with what a person would mention. The things the Look counted and the room are background, on their own line.
    // Only what is in the newest picture: an earlier sighting reads as something in front of the robot now.
    const newest = scene.look?.objects.filter((object) => object.lastSeen >= newestLook) ?? [];
    const person = newest.find((object) => object.label === PERSON_LABEL);
    const things = newest.map(objectPhrase);
    const nothing = things.length ? "nothing that stands out" : "nothing it recognises";
    parts.push(`Looked ${seconds} seconds ago (it may be out of date): ${aged(scene.words.main) || (person ? objectPhrase(person) : nothing)}`);
    background = backgroundLine([scene.look?.roomType ? `room: ${scene.look.roomType}` : "", things.join(", "), aged(scene.words.background)].filter(Boolean).join("; "));
  }
  const cameraWatch = getDeviceSettingValue(deviceId, "robot.camera.watch_level");
  if (cameraWatch !== "off" && scene.faces && (scene.faces.names.length || scene.faces.unknown > 0)) {
    // Anyone whose print is gone, who is deleted or who is now off drops out of the cached names before the line is built.
    const current = nameableFaces(scene);
    const recognized = current.length ? current.map((entry) => entry.name).join(", ") : "none";
    // PM-R3: what the asker themselves stated about these people rides with their names, and only on their own turn.
    const relations = asker ? relationPhrases(asker, current.map((entry) => entry.personId)) : [];
    parts.push(`Recognized from enrolled faces: ${recognized}.${relations.length ? ` ${relations.join(" ")}` : ""}${scene.faces.unknown > 0 ? ` plus ${scene.faces.unknown} not recognized.` : ""}${scene.faces.seenBefore ? ` ${scene.faces.seenBefore} of them seen before; who they are is not known.` : ""}${!current.length && scene.faces.unknown > 0 ? " The person in view now is not someone you named earlier in this talk; do not call them by any earlier name." : ""}`);
  }
  const light = scene.brightness === "unknown" && scene.look ? scene.look.light : scene.brightness;
  const appearance = asked && scope !== "confirm" ? appearanceLine(deviceId, (scene.faces?.names ?? []).filter((entry) => faceHooks?.stillNameable(entry.personId)), now) : "";
  if (appearance) parts.push(appearance);
  const joined = parts.join("; ");
  // Where there are recognized names, the guidance says who may be named by name and who may not.
  const guidance = cameraWatch !== "off" && scene.faces ? " Name only the people listed as recognized; for everyone else never name anyone from how they look." : "";
  // A description can outlive the person in it, so say plainly when the robot's own detector sees nobody.
  const nobody = inView === 0 ? " You cannot see anyone right now; if asked, say you cannot see them." : "";
  const old = seconds > OLD_PICTURE_S ? " This picture is old: do not say what you see now or that you are looking at anything." : "";
  const lines = [`${joined.endsWith(".") ? joined : `${joined}.`}${guidance}${old}`, `Light: ${light}. People in view: ${people}.${nobody}`];
  if (background) lines.push(background);
  lines.push(BRIEF_SEEN_LINE);
  if (scope === "confirm") lines.push(MORE_VISIBLE_LINE);
  return lines.join("\n");
}

/** The faces that may be told for this robot, to its turns and its Mind view alike: nothing while camera watching is off. */
export function tellableFaces(deviceId: string, scene: RobotScene): { names: SceneFaces["names"]; unknown: number } {
  if (getDeviceSettingValue(deviceId, "robot.camera.watch_level") === "off" || !scene.faces) return { names: [], unknown: 0 };
  return { names: nameableFaces(scene), unknown: scene.faces.unknown };
}

/** The recognized people still allowed to be named: the same live-print check for the scene context line and the Mind view. */
export function nameableFaces(scene: RobotScene): SceneFaces["names"] {
  return faceHooks ? filterNameableNames(scene.faces?.names ?? [], (personId) => faceHooks!.stillNameable(personId)) : [];
}

/** Apply the live nameability check before exposing names from a cached scene. */
export function filterNameableNames(names: SceneFaces["names"], stillNameable: (personId: string) => boolean): SceneFaces["names"] {
  return names.filter((entry) => stillNameable(entry.personId));
}

/** "a person", "3 chairs", "a blue Tesla Model 3 (a guess)". Plain words; a person is only ever counted. */
function objectPhrase(object: SeenObject): string {
  if (object.label === PERSON_LABEL) return object.count === 1 ? "a person" : `${object.count} people`;
  const named = [object.colour, object.make, object.model].filter(Boolean).join(" ");
  const base = named ? `${named} ${object.kind ?? object.label}`.trim() : object.label;
  const counted = object.count > 1 ? `${object.count} ${base}s` : `a ${base}`;
  return object.uncertain && (object.make || object.model || object.kind) ? `${counted} (a guess)` : counted;
}

export type FrameOutcome =
  | { ok: true; scene: RobotScene }
  | { ok: false; status: 400 | 403 | 413 | 415 | 429 | 503; code: string; error: string };

export interface FrameInput {
  deviceId: string;
  bytes: Uint8Array;
  /** The robot's own face count for this frame, when it has one. */
  people: number | null;
  brightness: Brightness;
  /** "scene" is the robot's background refresh; "ask" is a look the person asked for (allowed in on_demand mode). */
  purpose: "scene" | "ask";
  /** A glance toward where a person was looking: the robot's own policy already spaces these, so the 4 s scene pace does not apply. */
  sharedLook?: boolean;
  now?: number;
}

export function isJpeg(bytes: Uint8Array): boolean {
  return bytes.byteLength >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8;
}

let captionForTests: ((bytes: Uint8Array, role: string) => Promise<string | null>) | null = null;
/** Test seam: the description of a picture, without a Stack. It is handed the role the real call uses. */
export function __setCaptionForTests(fn: ((bytes: Uint8Array, role: string) => Promise<string | null>) | null): void {
  captionForTests = fn;
}

/** The role that writes the description. */
const DESCRIPTION_ROLE = "vision";

const DESCRIBE_OPTIONS = { max_tokens: 160, temperature: 0.2, thinking: false, dropReasoning: true } as const;

/** The Stack's vision role writes the description. When that call fails, the same messages go to the chat role once, only if its
 * running model reads pictures; the failure is logged naming the role and its error code only, never the picture. If both fail the answer is a plain null: the robot keeps the
 * description it already had. */
async function describeWithVisionRole(bytes: Uint8Array): Promise<SceneWords | null> {
  const said = await askForDescription(bytes);
  const words = said ? readSceneWords(said) : null;
  return words && wholeScene(words) ? words : null;
}

async function askForDescription(bytes: Uint8Array): Promise<string | null> {
  if (captionForTests) return captionForTests(bytes, DESCRIPTION_ROLE);
  const image: LlmImagePart = {
    id: "robot-camera",
    name: "camera",
    url: `data:image/jpeg;base64,${Buffer.from(bytes).toString("base64")}`,
    reservedTokens: 1500,
  };
  const messages: LlmMessage[] = [
    { role: "system", content: SCENE_SYSTEM },
    { role: "user", content: SCENE_QUESTION, images: [image] },
  ];
  let result = await complete(DESCRIPTION_ROLE, messages, DESCRIBE_OPTIONS);
  if (!result.ok) {
    const retry = (await chatModelReadsPictures()).imageParts;
    console.warn(`robot scene description: the ${DESCRIPTION_ROLE} role failed (${result.code}); ${retry ? "retrying on the chat role" : "the chat role reads no pictures, so no retry"}`);
    if (retry) result = await complete("chat", messages, DESCRIBE_OPTIONS);
  }
  return result.ok ? result.value.text : null;
}

/** The labels and counts of one picture as one comparable string, so a scene that moved can be told from one that did not. */
function labelSignature(objects: LookResult["objects"]): string {
  return objects.map((object) => `${object.label}:${object.count}`).sort().join(",");
}

/** Callers waiting for the next picture a robot sends. The bytes go to the caller's hands only, and are kept nowhere. */
const pictureTaps = new Map<string, Array<(bytes: Uint8Array) => void>>();

/** PERCEPT-59: one still from this robot's own camera, taken when an adult asked for something that needs a look (what is on the screen).
 * Asks the robot for a picture and hands back the next one it sends, or null after maxMs or when its camera is off. Nothing is stored. */
export function pictureOnce(deviceId: string, maxMs = 8_000): Promise<Uint8Array | null> {
  if (robotVisionMode(deviceId) === "none") return Promise.resolve(null);
  askForPicture(deviceId);
  return new Promise((resolve) => {
    const taps = pictureTaps.get(deviceId) ?? [];
    const tap = (bytes: Uint8Array) => { clearTimeout(timer); resolve(bytes); };
    const timer = setTimeout(() => {
      const left = (pictureTaps.get(deviceId) ?? []).filter((t) => t !== tap);
      if (left.length) pictureTaps.set(deviceId, left); else pictureTaps.delete(deviceId);
      resolve(null);
    }, maxMs);
    (timer as { unref?: () => void }).unref?.();
    taps.push(tap);
    pictureTaps.set(deviceId, taps);
  });
}

/** A picture sent while somebody was talking: the same checks, no look and no description, nothing kept of it. */
export async function acceptSpeakingFrame(deviceId: string, bytes: Uint8Array): Promise<Extract<FrameOutcome, { ok: false }> | null> {
  if (robotVisionMode(deviceId) === "none" || robotVisionMode(deviceId) === "on_demand") return { ok: false, status: 403, code: "vision_off", error: "This robot does not watch on its own. Turn on Robot vision in Settings to let it." };
  if (bytes.byteLength > MAX_FRAME_BYTES) return { ok: false, status: 413, code: "too_large", error: "A camera picture must be under 512 KB. Send a smaller one." };
  if (!isJpeg(bytes)) return { ok: false, status: 415, code: "not_jpeg", error: "A camera picture must be a JPEG." };
  await faceHooks?.speaking(bytes, deviceId);
  return null;
}

/** Take one picture from a robot: check the setting, the size, the type and the pace, describe it, drop it, keep the sentence. */
export async function acceptFrame(input: FrameInput): Promise<FrameOutcome> {
  const now = input.now ?? Date.now();
  const mode = robotVisionMode(input.deviceId);
  if (mode === "none") return { ok: false, status: 403, code: "vision_off", error: "This robot's camera is turned off in Settings, so Home does not take pictures from it. Turn on Robot vision for this robot to use it." };
  if (mode === "on_demand" && input.purpose !== "ask") return { ok: false, status: 403, code: "vision_on_demand", error: "This robot looks only when someone asks it to. Send a picture only for an ask, or set Robot vision to Always watching." };
  if (input.bytes.byteLength > MAX_FRAME_BYTES) return { ok: false, status: 413, code: "too_large", error: "A camera picture must be under 512 KB. Send a smaller one." };
  if (!isJpeg(input.bytes)) return { ok: false, status: 415, code: "not_jpeg", error: "A camera picture must be a JPEG." };
  const taps = pictureTaps.get(input.deviceId);
  if (taps) {
    pictureTaps.delete(input.deviceId);
    for (const tap of taps) tap(new Uint8Array(input.bytes));
  }
  const scene = input.purpose === "scene";
  const clock = input.sharedLook ? lastSharedLookAt : scene ? lastSceneFrameAt : lastFrameAt;
  const last = clock.get(input.deviceId);
  const floor = input.sharedLook ? MIN_FRAME_INTERVAL_MS : scene ? SCENE_FRAME_INTERVAL_MS : MIN_FRAME_INTERVAL_MS;
  if (last !== undefined && now - last < floor) return { ok: false, status: 429, code: "too_fast", error: "Pictures are coming too fast. Wait a few seconds between pictures." };
  // ROBOT-VISION-BUSY-01: a look never competes with real work. A background look waits for any running
  // chat turn; and only one picture is described at a time per robot (dropped, never stacked). Nothing touches the model before these.
  // An asked picture joins the look already in flight instead of being refused: the person gets the answer from the picture that is
  // being described now. A background look is still dropped rather than queued.
  // HUM-86: a shared look is taken while a turn runs (people point at things while they talk, and the Look names objects without a language model),
  // and waits for the picture in flight like an asked one; the robot's log showed it dropped as busy every time someone was talking.
  if ((!scene || input.sharedLook) && captioning.has(input.deviceId)) await waitForLook(input.deviceId);
  const busy = (scene && !input.sharedLook && activeTurnCount() > 0 && !wantsPicture(input.deviceId, now)) || captioning.has(input.deviceId);
  if (busy) return { ok: false, status: 503, code: "busy", error: "Home is busy with something else right now, so the robot skipped this look. It will try again later." };
  clock.set(input.deviceId, now);
  captioning.add(input.deviceId);
  let settleLook: () => void = () => {};
  looksInFlight.set(input.deviceId, new Promise<void>((resolve) => { settleLook = resolve; }));
  // LOOK-01: the Stack's Look names what is in the picture with no language model; an asked look also gets per-object details. The
  // Stack's vision role writes the description on top of that: always for an ask, always while there is none, whenever the scene
  // changed or grew old, and otherwise the description already kept is carried over.
  let described: SceneWords | null = null;
  let look: LookResult | null = null;
  let signature = "";
  let madeAt = now;
  // ROBOT-FACE-NAMING: matching faces costs a model call, so it happens only where there is someone to match against, only when the
  // picture holds something new or the last result went stale, and never alongside a running chat turn on a background look.
  const eligible = faceHooks?.enrolled(input.deviceId) ?? [];
  const rememberedFaces = lastRecognition.get(input.deviceId);
  let faces: SceneFaces | undefined;
  try {
    const detail = scene ? "fast" : "detailed";
    look = await lookViaStack(input.bytes, detail, input.deviceId);
    // A Stack without the detailed tier yet answers an asked look with 422; the same picture still gets a fast look before Home gives up.
    if (look === null && detail === "detailed") look = await lookViaStack(input.bytes, "fast", input.deviceId);
    signature = look ? labelSignature(look.objects) : "";
    const previous = lastDescription.get(input.deviceId);
    // A carried-over description older than twice the stale window is not used at all: the room behind it is gone.
    const kept = previous && now - previous.at < 2 * CAPTION_STALE_MS ? previous : undefined;
    const age = kept ? now - kept.at : Number.POSITIVE_INFINITY;
    const changed = !kept || signature !== kept.signature || input.people !== kept.people;
    if (input.purpose === "ask" || !kept || age >= CAPTION_STALE_MS || (changed && age >= RECAPTION_MIN_GAP_MS)) {
      described = await describeWithVisionRole(input.bytes);
    }
    const faceSignature = `${signature}|${input.people ?? "unknown"}`;
    // Appearance guesses are an independent opt-in to face detection. Without an enrolled print,
    // detection may run only when unnamed-face memory or appearance guesses were explicitly enabled.
    const facesWorthRunning = (eligible.length > 0 || faceHooks?.remembers(input.deviceId) === true || faceHooks?.describes?.(input.deviceId) === true) && (input.purpose === "ask" || !rememberedFaces || rememberedFaces.signature !== faceSignature || now - rememberedFaces.at >= FACE_RECOGNITION_STALE_MS);
    // PLACE-06: a face in a picture or on a screen is never someone here, so those are painted black first. A picture that cannot be
    // checked is not matched: the names already kept stand.
    const safe = facesWorthRunning && !(scene && activeTurnCount() > 0) ? await maskPictured(input.bytes) : null;
    if (safe) {
      const passStarted = performance.now();
      const matched = await faceHooks!.recognize(safe, input.deviceId);
      noteFacePassMs(performance.now() - passStarted);
      faces = { names: matched.names, unknown: matched.unknown, ...(matched.seenBefore === undefined ? {} : { seenBefore: matched.seenBefore }), at: now };
      lastRecognition.set(input.deviceId, { at: now, signature: faceSignature });
    } else {
      // Nothing new to match: the names already kept stand until the scene they came from expires.
      const earlier = scenes.get(input.deviceId)?.faces;
      if (earlier && now - earlier.at < SCENE_TTL_MS) faces = earlier;
    }
  } finally {
    captioning.delete(input.deviceId);
    looksInFlight.delete(input.deviceId);
    settleLook();
  }
  // A carried-over description keeps the clock and the picture facts of the description it came from, so "changed since the last
  // description" is measured against that description and not against the frame that only reused it.
  const stored = lastDescription.get(input.deviceId);
  const kept = stored && now - stored.at < 2 * CAPTION_STALE_MS ? stored : undefined;
  const carried = described === null && kept !== undefined;
  const words = described ?? kept?.words ?? { main: "", background: "" };
  const caption = described ? wholeScene(described) : null;
  const text = wholeScene(words);
  madeAt = carried ? kept.at : now;
  if (text) lastDescription.set(input.deviceId, { words, at: madeAt, signature: carried ? kept.signature : signature, people: carried ? kept.people : input.people });
  if (look === null && !text) return { ok: false, status: 503, code: "no_vision", error: "Home's vision model is not describing pictures right now. Check Settings, System, and try again." };
  const brightness: Brightness = input.brightness !== "unknown" ? input.brightness : look ? look.scene.light : "unknown";
  const result: RobotScene = {
    caption: text,
    words,
    people: input.people,
    brightness,
    at: now,
    captionAt: text ? madeAt : null,
    expiresAt: now + SCENE_TTL_MS,
    ...(look ? { look: mergeLook(scenes.get(input.deviceId)?.look, look, now) } : {}),
    ...(faces ? { faces } : {}),
  };
  if (look) labelSharedLook(input.deviceId, look.objects.map((o) => ({ label: o.label, count: o.count })), input.now ?? Date.now());
  if (faces) void import("@/lib/perception/greetOnArrival").then(({ greetArrivals, greetStrangers }) => { greetArrivals(input.deviceId, faces!.names, now); greetStrangers(input.deviceId, faces!.unknown, now); }).catch(() => undefined);
  if (faces) void import("@/lib/perception/walkInWatch").then(({ noteRobotFaces }) => noteRobotFaces(input.deviceId, faces!.names, faces!.unknown, now)).catch(() => undefined);
  if (now >= (forgottenAt.get(input.deviceId) ?? 0)) {
    scenes.set(input.deviceId, result);
    if (caption) noteHistory(input.deviceId, caption, now);
    // PERCEPT-34: while a task runs on this device, each newly described scene is judged. Only with a live task, so no model call
    // otherwise. Fire and forget; errors are swallowed.
    if (caption && activeTask(input.deviceId, now)) void onScene(input.deviceId, caption, now).catch(() => undefined);
    // A spoken "tell me when someone dozes off" watch reads new descriptions; with no such watch this does nothing.
    if (caption) void import("@/lib/perception/walkInWatch").then(({ noteRobotCaption }) => noteRobotCaption(input.deviceId, caption, now)).catch(() => undefined);
    // PERCEPT-47: the frame itself goes through the action window while a task runs; a call with no task only empties it.
    void onTaskFrame(input.deviceId, input.bytes, now).catch(() => undefined);
    // A focus task reads this fresh Look only, never labels carried over from earlier pictures.
    if (look) onFocusLook(input.deviceId, look.objects.map((object) => object.label), now);
    // PERCEPT-35: a pet coming into view may earn one remark. A failure here never fails the frame.
    if (result.look) {
      const labels = result.look.objects.map((object) => object.label);
      const others = (result.people ?? 0) > 1;
      // Loaded when first needed: a static import here closes a module cycle through the companion code.
      void import("@/lib/perception/robotRemarks")
        .then(({ remarkOnScene }) => remarkOnScene(input.deviceId, labels, others, now))
        .catch((error) => console.error(`[robot-remarks] Could not offer a remark: ${(error as Error).message}`));
    }
  }
  else lastDescription.delete(input.deviceId);   // this look began in the conversation before
  return { ok: true, scene: result };
}
