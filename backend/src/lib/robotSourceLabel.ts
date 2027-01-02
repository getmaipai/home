// One source label per heard line (docs/design/source-from-room-map-2026-12-31.md). This module alone decides what a sound came from:
// a person, a screen the room map remembers, the bot's own voice, or unknown. It reads the room map (placeMemory), what the bot saw while
// the line was spoken (robotSourceEvidence), where the wake word was said, and the TV direction a person taught or Home learned. Everything
// it keeps is per bot, in this process's memory: numbers and tokens, never words, a name or a picture. Consumers read the label; none of
// them keeps its own idea of where a loudspeaker is.
import { robotBearingOffset } from "@/lib/findAim";
import { rememberedScreens, type ScreenKind } from "@/lib/placeMemory";
import { currentPlace } from "@/lib/placeRoom";
import { EMPTY_LOOKS_FOR_LOUDSPEAKER, SAME_PLACE_RAD, makeEmptyDirections, type EmptyDirections, type EvidenceSummary } from "@/lib/robotSourceEvidence";
import { matchesIgnoredTvDirection } from "@/lib/robotTvDirection";
import { learnedTvSnapshot } from "@/lib/robotTvLearning";
import type { VoiceKind } from "@/lib/voiceHeardBefore";

export type SourceKind = "person" | "screen" | "own_voice" | "unknown";
export type SourceCue =
  | "face_at_voice" | "wake_direction" | "answered_direction" | "voice_person"
  | "map_screen" | "looked_empty" | "empty_before" | "tv_direction" | "voice_media" | "beam_at_screen"
  | "away_from_wake" | "self_voice" | "screen_in_line" | "no_direction" | "no_map";

export interface SourceLabel {
  source: SourceKind;
  /** Which remembered screen, only with source "screen" and only from the room map. */
  thing?: ScreenKind;
  confidence: number;
  evidence: SourceCue[];
  /** Where the line came from, in degrees in the bot's own frame, left positive. */
  bearingDeg?: number;
  /** The matched map screen, same frame. */
  screenBearingDeg?: number;
}

export interface SourceLineInput {
  /** The line's direction in the frame of a `direction` message (radians, pi/2 straight ahead). */
  directionRad?: number;
  evidence?: EvidenceSummary;
  /** A caller that has no evidence samples but knows a face sat at the voice. */
  faceAtVoice?: boolean;
  /** True while a wake is open and unspent: only then does the wake direction count. */
  wakeOpen?: boolean;
  nowMs?: number;
  /** Judge without changing what this module remembers; `apply` on the result makes the changes later (a kept clip). */
  readOnly?: boolean;
}

export interface ScreenLook { yawDeg: number; why: "screen_spoke" | "map_screen" | "other_voice" }

export interface SourceLabeler {
  /** A wake word was said from here (undefined when the bot could not tell). */
  woke(directionRad: number | undefined, nowMs?: number): void;
  /** Home answered a line from here: that is where the person it talks with is. */
  answered(directionRad: number | undefined, nowMs?: number): void;
  label(input: SourceLineInput): SourceLabel & { apply?: () => void };
  /** The same label after the voice history said what kind of voice this is. */
  withVoice(label: SourceLabel, kind: VoiceKind | null | undefined): SourceLabel;
  /** One raw direction reading, for finding the other voice in a room with no map. */
  noteDirection(directionRad: number, nowMs?: number): void;
  /** Where to aim the head for a picture of the screen, or null when nothing says where one is. */
  screenToLookAt(nowMs?: number): ScreenLook | null;
  /** Whether a screen this bot knows of stands at a bearing (degrees from its front, left positive). */
  hasScreenAt(bearingDeg: number, nowMs?: number): boolean;
  /** Where the room map's television stands, in degrees from the bot's front (left positive), or null. */
  televisionBearing(nowMs?: number): number | null;
  /** A bearing (degrees) that kept talking with no map screen behind it and is due one look, or null. Asking marks it as looked at. */
  freshLookDue(nowMs?: number): number | null;
  /** A look just showed a screen at this yaw (degrees from the bot's front, left positive). Kept in memory, so a bot with no room map
   * yet still knows where the screen it found is. */
  sawScreen(thing: ScreenKind, yawDeg: number, nowMs?: number): void;
  snapshot(): { empty: Array<{ direction: number; count: number }>; wakeRad: number | undefined; answeredRad: number | undefined };
}

/** A line this close to where the wake word was said (about 23 degrees) is the person who said it. */
export const WAKE_DIRECTION_RAD = 0.4;
/** A line this close to the place last answered is the same person. */
export const ANSWERED_DIRECTION_RAD = 0.35;
/** A line within this many degrees of a remembered screen bearing comes from that screen's place. */
export const MAP_SCREEN_DEG = 20;
/** The place last answered says where the person is for this long. */
const ANSWERED_KEEP_MS = 120_000;
/** A screen that spoke this recently is the one "what are we watching" means. */
const SPOKE_KEEP_MS = 60_000;
/** Raw direction readings older than this say nothing about the room now. */
const DIRECTION_KEEP_MS = 30_000;
/** Fewer readings than this is a cough or a door, not a second voice. */
const MIN_OTHER_READINGS = 3;
/** A laptop or a phone moves: its map bearing is trusted this long after it was last seen. */
const MOVABLE_TRUST_MS = 2 * 3600_000;
/** Unexplained lines from one bearing inside the window that earn one aimed look, and how long before that bearing earns another. */
const FRESH_LOOK_LINES = 3;
const FRESH_LOOK_WINDOW_MS = 60_000;
const FRESH_LOOK_EVERY_MS = 10 * 60_000;

const TWO_PI = 2 * Math.PI;
const radGap = (a: number, b: number): number => { const d = Math.abs(a - b) % TWO_PI; return Math.min(d, TWO_PI - d); };
const degGap = (a: number, b: number): number => { const d = Math.abs(a - b) % 360; return d > 180 ? 360 - d : d; };
/** A `direction` message as a head angle: degrees, left positive, zero straight ahead. */
export const yawDegOf = (rad: number): number => { const deg = 90 - (rad * 180) / Math.PI; return deg > 180 ? deg - 360 : deg < -180 ? deg + 360 : deg; };

const PERSON_CUES: ReadonlySet<SourceCue> = new Set(["face_at_voice", "wake_direction", "answered_direction", "voice_person"]);
/** Cues that say a place is a loudspeaker's. One empty look is not among them: a person can be out of view once. */
const PLACE_CUES: ReadonlySet<SourceCue> = new Set(["map_screen", "empty_before", "tv_direction", "voice_media"]);

/** A map bearing moved into the bot's own frame, kept within plus or minus 180 degrees. */
const inBotFrame = (deg: number): number => { const turned = ((deg % 360) + 360) % 360; return turned > 180 ? turned - 360 : turned; };

/** The rules of the design note, in order. Pure: the cues in, the label out. */
function decide(cues: SourceCue[], base: { bearingDeg?: number; screen?: { thing?: ScreenKind; bearingDeg: number } }): SourceLabel {
  const has = (cue: SourceCue): boolean => cues.includes(cue);
  const where = { ...(base.bearingDeg === undefined ? {} : { bearingDeg: base.bearingDeg }), ...(base.screen ? { screenBearingDeg: base.screen.bearingDeg } : {}) };
  const inLine = (): SourceCue[] => (has("map_screen") && !has("screen_in_line") ? [...cues, "screen_in_line"] : cues);
  if (has("self_voice")) return { source: "own_voice", confidence: 0.9, evidence: cues, ...where };
  if (has("face_at_voice")) return { source: "person", confidence: 0.9, evidence: inLine(), ...where };
  // A remembered screen says a screen is there, not that it is the one talking: a laptop, monitor or phone has a person in front of it by
  // nature. Only a television's place speaks for itself; any other needs a second sign of a loudspeaker.
  const loneDeskScreen = has("map_screen") && base.screen?.thing !== "tv" && !has("looked_empty") && !cues.some((cue) => cue !== "map_screen" && PLACE_CUES.has(cue));
  const place = loneDeskScreen ? [] : cues.filter((cue) => PLACE_CUES.has(cue));
  const sawNobody = has("looked_empty") || has("empty_before");
  const whereThePersonIs = has("wake_direction") || has("answered_direction");
  // The wake word was said from here, or Home is talking with someone here: a screen on the same bearing does not make them a screen,
  // unless the bot looked and saw nobody.
  // Home answered a line from here a moment ago: the follow-up from the same place is that person, even when the bot then looked and saw
  // nobody. A person on a screen's bearing whose face the camera never holds (on a couch, off to the side) is the usual case, and one empty
  // look after an answer would otherwise set their next line aside as the screen (a robot, 2027-01-02).
  if (has("answered_direction") && place.length > 0) return { source: "person", confidence: 0.55, evidence: inLine(), ...where };
  if (whereThePersonIs && place.length > 0 && !sawNobody) return { source: "person", confidence: 0.55, evidence: inLine(), ...where };
  if (place.length > 0) {
    const count = place.length + (has("looked_empty") ? 1 : 0);
    return { source: "screen", ...(has("map_screen") && base.screen?.thing ? { thing: base.screen.thing } : {}), confidence: count >= 3 ? 0.9 : count === 2 ? 0.8 : 0.6, evidence: cues, ...where };
  }
  if (cues.some((cue) => PERSON_CUES.has(cue))) return { source: "person", confidence: 0.6, evidence: loneDeskScreen ? inLine() : cues, ...where };
  return { source: "unknown", confidence: base.bearingDeg === undefined ? 0 : 0.3, evidence: loneDeskScreen ? inLine() : cues, ...where };
}

interface Spoke { yawDeg: number; at: number; mapped: boolean; source: SourceKind }

function makeSourceLabeler(deviceId: string): SourceLabeler {
  const empty: EmptyDirections = makeEmptyDirections();
  let wake: { rad: number | undefined; at: number } | null = null;
  let answeredAt: { rad: number; at: number } | null = null;
  const directions: Array<{ rad: number; at: number }> = [];
  const spoke: Spoke[] = [];
  const looked: Array<{ yawDeg: number; at: number }> = [];
  const sawScreens: Array<{ thing: ScreenKind; yawDeg: number; at: number }> = [];

  /** The screens of the room this bot stands in, in its own frame. Null when it has no current place. */
  const mapScreens = (now: number): Array<{ thing: ScreenKind; bearingDeg: number }> | null => {
    // Screens a look of this bot's own just showed, newest first: they are the map until a survey has one.
    const seen = sawScreens.filter((one) => now - one.at <= MOVABLE_TRUST_MS).reverse().map((one) => ({ thing: one.thing, bearingDeg: one.yawDeg }));
    const place = currentPlace(deviceId);
    if (!place) return seen.length ? seen : null;
    const offset = robotBearingOffset(deviceId);
    try {
      const mapped = rememberedScreens(place.placeId)
        .filter((one) => one.thing === "tv" || one.thing === "monitor" || now - Date.parse(one.lastSeenAt) <= MOVABLE_TRUST_MS)
        .map((one) => ({ thing: one.thing, bearingDeg: inBotFrame(one.bearingDeg - offset) }));
      return [...mapped, ...seen.filter((one) => !mapped.some((known) => degGap(known.bearingDeg, one.bearingDeg) <= MAP_SCREEN_DEG))];
    } catch { return seen.length ? seen : null; } // the map is a cue: a read that fails never fails a line
  };

  const tvDirection = (rad: number): boolean => {
    try {
      if (matchesIgnoredTvDirection(deviceId, rad)) return true;
      return learnedTvSnapshot().candidates.some(([device, candidate]) => device === deviceId && candidate.confidence >= 10 && radGap(candidate.direction, rad) <= 0.2);
    } catch { return false; }
  };

  const remember = (entry: Spoke, now: number): void => {
    spoke.push(entry);
    while (spoke.length > 0 && (now - spoke[0]!.at > 5 * FRESH_LOOK_WINDOW_MS || spoke.length > 64)) spoke.shift();
  };

  return {
    hasScreenAt: (bearingDeg, nowMs = Date.now()) => mapScreens(nowMs)?.some((one) => degGap(one.bearingDeg, bearingDeg) <= MAP_SCREEN_DEG) ?? false,
    woke(directionRad, nowMs = Date.now()) { wake = { rad: directionRad, at: nowMs }; },
    answered(directionRad, nowMs = Date.now()) { if (directionRad !== undefined && Number.isFinite(directionRad)) answeredAt = { rad: directionRad, at: nowMs }; },
    label(input) {
      const now = input.nowMs ?? Date.now();
      const rad = input.directionRad !== undefined && Number.isFinite(input.directionRad) ? input.directionRad : undefined;
      const seen = input.evidence !== undefined && input.evidence.samples > 0 ? input.evidence : undefined;
      const commit = (): void => { if (seen) empty.note(rad, seen); };
      const cues: SourceCue[] = [];
      if (seen?.selfVoice === true) cues.push("self_voice");
      if (seen?.faceAtVoice === true || (seen === undefined && input.faceAtVoice === true)) cues.push("face_at_voice");
      if (rad === undefined) {
        cues.push("no_direction");
        const label = decide(cues, {});
        if (input.readOnly === true) return { ...label, apply: commit };
        commit();
        return label;
      }
      const bearingDeg = yawDegOf(rad);
      if (input.wakeOpen === true && wake && wake.rad !== undefined) cues.push(radGap(wake.rad, rad) <= WAKE_DIRECTION_RAD ? "wake_direction" : "away_from_wake");
      if (answeredAt && now - answeredAt.at <= ANSWERED_KEEP_MS && radGap(answeredAt.rad, rad) <= ANSWERED_DIRECTION_RAD) cues.push("answered_direction");
      const screens = mapScreens(now);
      // A television anywhere on the bearing comes before a nearer desk screen: it may be the one heard from behind it.
      const screen = screens?.filter((one) => degGap(one.bearingDeg, bearingDeg) <= MAP_SCREEN_DEG).sort((a, b) => Number(b.thing === "tv") - Number(a.thing === "tv") || degGap(a.bearingDeg, bearingDeg) - degGap(b.bearingDeg, bearingDeg))[0];
      if (screen) cues.push("map_screen");
      if (seen?.noFaceAtVoice === true) cues.push("looked_empty");
      // A face verified at the voice in a mixed line is a person; the marked place beside it is the loudspeaker, not this line's source.
      // This line's own empty look counts toward the mark, as it will once it is kept.
      const mark = empty.entries().find((one) => radGap(one.direction, rad) <= SAME_PLACE_RAD);
      const marked = empty.suspected(rad) || (seen?.noFaceAtVoice === true && mark !== undefined && mark.count + 1 >= EMPTY_LOOKS_FOR_LOUDSPEAKER);
      if (marked && !cues.includes("face_at_voice")) cues.push("empty_before");
      if (tvDirection(rad)) cues.push("tv_direction");
      const beam = seen?.strongestBeam;
      if (beam && !screen && screens?.some((one) => degGap(one.bearingDeg, beam.bearing_deg) <= MAP_SCREEN_DEG)) cues.push("beam_at_screen");
      if (!screens || screens.length === 0) cues.push("no_map");
      const label = decide(cues, { bearingDeg, ...(screen ? { screen } : {}) });
      const keep = (): void => { commit(); remember({ yawDeg: label.source === "screen" && screen ? screen.bearingDeg : bearingDeg, at: now, mapped: screen !== undefined, source: label.source }, now); };
      if (input.readOnly === true) return { ...label, apply: keep };
      keep();
      return label;
    },
    withVoice(label, kind) {
      if (kind !== "media" && kind !== "person") return label;
      const cue: SourceCue = kind === "media" ? "voice_media" : "voice_person";
      if (label.evidence.includes(cue)) return label;
      const next = decide([...label.evidence, cue], { ...(label.bearingDeg === undefined ? {} : { bearingDeg: label.bearingDeg }), ...(label.screenBearingDeg !== undefined ? { screen: { ...(label.thing ? { thing: label.thing } : {}), bearingDeg: label.screenBearingDeg } } : {}) });
      return next;
    },
    noteDirection(directionRad, nowMs = Date.now()) {
      if (!Number.isFinite(directionRad)) return;
      while (directions.length > 0 && (nowMs - directions[0]!.at > DIRECTION_KEEP_MS || directions.length >= 120)) directions.shift();
      directions.push({ rad: directionRad, at: nowMs });
    },
    screenToLookAt(nowMs = Date.now()) {
      const last = [...spoke].reverse().find((one) => one.source === "screen" && nowMs - one.at <= SPOKE_KEEP_MS);
      if (last) return { yawDeg: last.yawDeg, why: "screen_spoke" };
      const mapped = mapScreens(nowMs)?.[0];
      if (mapped) return { yawDeg: mapped.bearingDeg, why: "map_screen" };
      const person = answeredAt && nowMs - answeredAt.at <= ANSWERED_KEEP_MS ? answeredAt.rad : wake?.rad;
      const others = directions
        .filter((one) => nowMs - one.at <= DIRECTION_KEEP_MS && (person === undefined || radGap(one.rad, person) > WAKE_DIRECTION_RAD))
        .map((one) => one.rad)
        .sort((a, b) => a - b);
      if (others.length < MIN_OTHER_READINGS) return null;
      return { yawDeg: yawDegOf(others[Math.floor(others.length / 2)]!), why: "other_voice" };
    },
    televisionBearing: (nowMs = Date.now()) => mapScreens(nowMs)?.find((one) => one.thing === "tv")?.bearingDeg ?? null,
    freshLookDue(nowMs = Date.now()) {
      const recent = spoke.filter((one) => nowMs - one.at <= FRESH_LOOK_WINDOW_MS && !one.mapped && (one.source === "unknown" || one.source === "screen"));
      for (const one of recent) {
        if (recent.filter((other) => degGap(other.yawDeg, one.yawDeg) <= MAP_SCREEN_DEG).length < FRESH_LOOK_LINES) continue;
        if (looked.some((done) => nowMs - done.at <= FRESH_LOOK_EVERY_MS && degGap(done.yawDeg, one.yawDeg) <= MAP_SCREEN_DEG)) continue;
        while (looked.length >= 16) looked.shift();
        looked.push({ yawDeg: one.yawDeg, at: nowMs });
        return one.yawDeg;
      }
      return null;
    },
    sawScreen(thing, yawDeg, nowMs = Date.now()) {
      if (!Number.isFinite(yawDeg)) return;
      for (let i = sawScreens.length - 1; i >= 0; i -= 1) if (degGap(sawScreens[i]!.yawDeg, yawDeg) <= MAP_SCREEN_DEG || sawScreens.length >= 8) sawScreens.splice(i, 1);
      sawScreens.push({ thing, yawDeg, at: nowMs });
    },
    snapshot: () => ({ empty: empty.entries(), wakeRad: wake?.rad, answeredRad: answeredAt?.rad }),
  };
}

const MAX_BOTS = 200;
const byDevice = new Map<string, SourceLabeler>();

/** The one labeler of a bot: what it remembers about the room's voices outlives a conversation, and is gone at a restart. */
export function sourceLabelerFor(deviceId: string): SourceLabeler {
  let labeler = byDevice.get(deviceId);
  if (!labeler) {
    if (byDevice.size >= MAX_BOTS) byDevice.delete(byDevice.keys().next().value!);
    labeler = makeSourceLabeler(deviceId);
    byDevice.set(deviceId, labeler);
  }
  return labeler;
}

export function __resetSourceLabelsForTests(): void { byDevice.clear(); }
