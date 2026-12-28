// PLACE-03: matching a robot's survey against the places Home knows (docs/design/place-memory-2026-12-15.md, section 3.2).
// Pure functions: no database, no network, no picture. A fingerprint picks the likely places; the things in view confirm it.
import { canonicalPlaceLabel, placeThingWeight } from "@/lib/placeLabels";

export type ThingClass = "object" | "text" | "screen" | "framed_picture" | "mirror" | "window" | "pet";

/** A thing the survey saw this time. */
export interface SeenThing {
  label: string;
  bearing_deg: number;
  class: ThingClass;
  brand: string | null;
}

/** A thing a place remembers. */
export interface PlaceThing extends SeenThing {
  id: string;
  stability: number;
  distinctiveness: number;
  times_seen: number;
  times_missed: number;
}

export interface PlaceCandidate {
  id: string;
  views: number[][];
  things: PlaceThing[];
}

export interface SurveyEvidence {
  views: number[][];
  things: SeenThing[];
  /** Where the robot looked (bearings), when it looked only here and there. Absent means everywhere. */
  yaws?: number[];
}

export interface RankedPlace {
  id: string;
  score: number;
}

export type Verdict = { verdict: "known" | "unsure"; id: string } | { verdict: "new"; id: null };

/** Only these help tell one place from another. A screen changes, a mirror shows the room, a window shows the weather, a pet moves. */
const COUNTED: ReadonlySet<ThingClass> = new Set(["object", "text", "framed_picture", "window"]);
const STORED: ReadonlySet<ThingClass> = new Set([...COUNTED, "screen"]);
export const ACCEPT_SCORE = 0.6;
export const NEW_SCORE = 0.45;
export const LEAD_MARGIN = 0.1;
const VIEW_WEIGHT = 0.9;
const BEARING_TOLERANCE_DEG = 30;
const DROP_AFTER_MISSES = 3;
const DROP_BELOW_STABILITY = 0.2;
const GAIN_WHEN_SEEN = 0.3;
const KEEP_WHEN_MISSED = 0.7;
const NEW_THING_STABILITY = 0.4;
const NEW_THING_DISTINCTIVENESS = 0.5;

export function cosine(a: number[], b: number[]): number {
  let dot = 0;
  let na = 0;
  let nb = 0;
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) {
    dot += a[i]! * b[i]!;
    na += a[i]! * a[i]!;
    nb += b[i]! * b[i]!;
  }
  return na === 0 || nb === 0 ? 0 : dot / Math.sqrt(na * nb);
}

/** The mean of the better half of the survey's best view matches; unmatched directions do not create false rooms. */
export function sweepScore(query: number[][], known: number[][]): number {
  if (query.length === 0 || known.length === 0) return 0;
  const scores = query.map((view) => Math.max(...known.map((other) => cosine(view, other)))).sort((a, b) => b - a);
  const count = Math.ceil(scores.length / 2);
  return scores.slice(0, count).reduce((sum, score) => sum + score, 0) / count;
}

function angleBetween(a: number, b: number): number {
  const diff = Math.abs(a - b) % 360;
  return diff > 180 ? 360 - diff : diff;
}

function sameThing(seen: SeenThing, known: SeenThing): boolean {
  if (seen.class !== known.class) return false;
  if (canonicalPlaceLabel(seen.label) !== canonicalPlaceLabel(known.label)) return false;
  if (angleBetween(seen.bearing_deg, known.bearing_deg) > BEARING_TOLERANCE_DEG) return false;
  if (seen.brand && known.brand && seen.brand.trim().toLowerCase() !== known.brand.trim().toLowerCase()) return false;
  return true;
}

const turn = (bearing: number, offset: number) => ((((bearing - offset + 180) % 360) + 360) % 360) - 180;

/** The remembered things this survey saw when turned by `offset`, each seen thing standing for one at most, and how far off they sat. */
function matchedAt(offset: number, seen: SeenThing[], counted: PlaceThing[]): { weight: number; count: number; error: number } {
  const free = seen.map((one) => ({ ...one, bearing_deg: turn(one.bearing_deg, offset) }));
  let weight = 0;
  let count = 0;
  let error = 0;
  for (const thing of counted) {
    let best = -1;
    for (let i = 0; i < free.length; i++) if (sameThing(free[i]!, thing) && (best < 0 || angleBetween(free[i]!.bearing_deg, thing.bearing_deg) < angleBetween(free[best]!.bearing_deg, thing.bearing_deg))) best = i;
    if (best < 0) continue;
    weight += thing.stability * thing.distinctiveness * placeThingWeight(thing.label);
    count++;
    error += angleBetween(free[best]!.bearing_deg, thing.bearing_deg);
    free.splice(best, 1);
  }
  return { weight, count, error };
}

/**
 * How far this survey is turned from the way the place was remembered. Bearings are measured from the robot's own front, so a robot set
 * down facing another way sees everything shifted by one angle. One thing alone never turns the room: any lone chair would fit any other.
 */
export function bearingOffset(seen: SeenThing[], things: PlaceThing[]): number {
  const counted = things.filter((thing) => COUNTED.has(thing.class)).sort((a, b) => b.stability * b.distinctiveness - a.stability * a.distinctiveness);
  let offset = 0;
  let found = matchedAt(0, seen, counted);
  for (const one of seen) {
    for (const thing of counted) {
      if (!sameThing({ ...one, bearing_deg: thing.bearing_deg }, thing)) continue;
      const candidate = turn(one.bearing_deg, thing.bearing_deg);
      const next = matchedAt(candidate, seen, counted);
      if (next.count < 2 || next.weight < found.weight || (next.weight === found.weight && next.error >= found.error)) continue;
      offset = candidate;
      found = next;
    }
  }
  return offset;
}

/** The survey's things turned into the place's own bearings. */
export function turnedBy<T extends { bearing_deg: number }>(seen: T[], offset: number): T[] {
  return offset === 0 ? seen : seen.map((one) => ({ ...one, bearing_deg: turn(one.bearing_deg, offset) }));
}

/** Half the camera's horizontal field of view: a thing this close to a look was in the picture. */
const HALF_VIEW_DEG = 35;

/** Could the robot have seen this thing? `looked` is in the place's own bearings; undefined means it looked everywhere. */
function inView(thing: SeenThing, looked: number[] | undefined): boolean {
  return !looked || looked.some((yaw) => angleBetween(yaw, thing.bearing_deg) <= HALF_VIEW_DEG);
}

/** How much of the place's remembered weight was seen again, 0 to 1; null when the survey saw nothing that counts (no evidence either way). */
export function landmarkScore(seen: SeenThing[], things: PlaceThing[], yaws?: number[]): number | null {
  if (!seen.some((thing) => COUNTED.has(thing.class))) return null;
  const counted = things.filter((thing) => COUNTED.has(thing.class));
  const offset = bearingOffset(seen, things);
  const { weight } = matchedAt(offset, seen, counted);
  const looked = yaws?.map((yaw) => turn(yaw, offset));
  const total = counted.filter((thing) => inView(thing, looked)).reduce((sum, thing) => sum + thing.stability * thing.distinctiveness * placeThingWeight(thing.label), 0);
  if (total === 0) return null;
  return Math.min(1, weight / total);
}

export function rankPlaces(evidence: SurveyEvidence, places: PlaceCandidate[]): RankedPlace[] {
  return places
    .map((place) => {
      const view = sweepScore(evidence.views, place.views);
      const things = landmarkScore(evidence.things, place.things, evidence.yaws);
      return { id: place.id, score: things === null ? view : VIEW_WEIGHT * view + (1 - VIEW_WEIGHT) * things };
    })
    .sort((a, b) => b.score - a.score);
}

export function decide(ranked: RankedPlace[], accept = ACCEPT_SCORE, margin = LEAD_MARGIN): Verdict {
  const top = ranked[0];
  if (!top || top.score < NEW_SCORE) return { verdict: "new", id: null };
  if (top.score < accept) return { verdict: "unsure", id: top.id };
  const second = ranked[1];
  if (!second || top.score - second.score >= margin) return { verdict: "known", id: top.id };
  return { verdict: "unsure", id: top.id };
}

export interface SightingResult {
  updated: PlaceThing[];
  added: SeenThing[];
  dropped: PlaceThing[];
}

/** After a survey of a place it knows: things seen again gain stability, things missed lose it and go after enough misses, new things are added. */
export function applySighting(known: PlaceThing[], seen: SeenThing[], _now: string, looked?: number[]): SightingResult {
  const updated: PlaceThing[] = [];
  const dropped: PlaceThing[] = [];
  const matchedSeen = new Set<SeenThing>();
  for (const thing of known) {
    if (!COUNTED.has(thing.class)) continue;
    const match = seen.find((one) => !matchedSeen.has(one) && sameThing(one, thing));
    if (match) {
      matchedSeen.add(match);
      updated.push({ ...thing, stability: thing.stability + (1 - thing.stability) * GAIN_WHEN_SEEN, times_seen: thing.times_seen + 1, bearing_deg: match.bearing_deg, brand: thing.brand ?? match.brand });
      continue;
    }
    if (!inView(thing, looked)) continue; // not looked at: it keeps what it had
    const missed: PlaceThing = { ...thing, stability: thing.stability * KEEP_WHEN_MISSED, times_missed: thing.times_missed + 1 };
    if (missed.times_missed >= DROP_AFTER_MISSES && missed.stability < DROP_BELOW_STABILITY) dropped.push(missed);
    else updated.push(missed);
  }
  const added = seen.filter((one) => STORED.has(one.class) && !matchedSeen.has(one));
  return { updated, added, dropped };
}

export const NEW_THING_DEFAULTS = { stability: NEW_THING_STABILITY, distinctiveness: NEW_THING_DISTINCTIVENESS };
