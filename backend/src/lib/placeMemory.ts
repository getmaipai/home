// PLACE-03: the place store (docs/design/place-memory-2026-12-15.md, RULES.md "Place memory" P1 to P6).
// A room is an entities row (kind place, place_kind area). Its views and things live in place_views and place_landmarks: fingerprints and
// everything that names a thing are encrypted at rest, nothing here is a picture, and forgetting is a real delete. Matching is lib/placeMatch.ts.
import { and, eq, inArray } from "drizzle-orm";
import { db } from "@/db";
import { entities, placeLandmarks, placeViews } from "@/db/schema";
import { newEntityId, newPlaceLandmarkId, newPlaceViewId } from "@/lib/id";
import { nextHlc } from "@/lib/hlc";
import { decryptSecret, encryptSecret } from "@/lib/secrets";
import { canonicalPlaceLabel } from "@/lib/placeLabels";
import { cosine, ACCEPT_SCORE, applySighting, bearingOffset, decide, NEW_THING_DEFAULTS, rankPlaces, turnedBy, type PlaceCandidate, type PlaceThing, type RankedPlace, type SeenThing, type ThingClass, type Verdict } from "@/lib/placeMatch";
import { redirectCurrentPlace } from "@/lib/placeRoom";

/** Each place keeps at most this many views, oldest first out, so a place that is visited often does not grow without end. */
export const MAX_VIEWS_PER_PLACE = 28;

/** Automatic survey processing must not merge or delete saved places or landmarks before real recordings are reviewed. */
export const AUTOMATIC_PLACE_AND_THING_RECORD_MERGING_ENABLED = false;

export interface SurveyView {
  yaw_deg: number;
  pitch_deg: number;
  light: "dark" | "dim" | "bright";
  model_id: string;
  model_sha256: string;
  vector: number[];
}

export interface Guess {
  statement: string;
  confidence: number;
  basis: string[];
  audience: "household" | "admin";
  source_urls?: string[];
}

export interface SurveyThing {
  label: string;
  class: ThingClass;
  bearing_deg: number;
  elevation_deg?: number;
  source_id?: string;
  brand?: string | null;
  model?: string | null;
  color?: string | null;
  text?: string | null;
  guesses?: Guess[];
  /** PLACE-05: where the thing sat in the frame it was first seen in, as fractions (x1 y1 x2 y2). Used to merge a brand read. */
  box?: number[] | null;
}

export interface Survey {
  views: SurveyView[];
  things: SurveyThing[];
}

interface Detail {
  label: string;
  brand: string | null;
  model: string | null;
  color: string | null;
  text: string | null;
  guesses: Guess[];
  elevation_deg?: number;
  source_id?: string;
}

const SOURCE = "survey";

function encode(value: unknown): string {
  return encryptSecret(JSON.stringify(value));
}
function decode<T>(value: string): T | null {
  try {
    return JSON.parse(decryptSecret(value)) as T;
  } catch {
    return null;
  }
}

function detailOf(thing: SurveyThing): Detail {
  return { label: canonicalPlaceLabel(thing.label), brand: thing.brand ?? null, model: thing.model ?? null, color: thing.color ?? null, text: thing.text ?? null, guesses: thing.guesses ?? [], ...(thing.elevation_deg === undefined ? {} : { elevation_deg: thing.elevation_deg }), ...(thing.source_id === undefined ? {} : { source_id: thing.source_id }) };
}

function insertView(placeId: string, view: SurveyView, now: string): void {
  db.insert(placeViews)
    .values({ id: newPlaceViewId(), placeId, yawDeg: view.yaw_deg, pitchDeg: view.pitch_deg, light: view.light, modelId: view.model_id, modelSha256: view.model_sha256, dim: view.vector.length, embeddingEncrypted: encode(view.vector), source: SOURCE, createdAt: now, updatedAt: now, hlc: nextHlc() })
    .run();
}

function insertThing(placeId: string, thing: SurveyThing, stability: number, distinctiveness: number, seen: number, now: string): void {
  db.insert(placeLandmarks)
    .values({
      id: newPlaceLandmarkId(), placeId, thingId: null, class: thing.class, bearingDeg: thing.bearing_deg, stability, distinctiveness, timesSeen: seen, timesMissed: 0,
      firstSeenAt: now, lastSeenAt: now, detailEncrypted: encode(detailOf(thing)), source: SOURCE, createdAt: now, updatedAt: now, hlc: nextHlc(),
    })
    .run();
}

function trimViews(placeId: string): void {
  const rows = db.select({ id: placeViews.id, createdAt: placeViews.createdAt }).from(placeViews).where(eq(placeViews.placeId, placeId)).all();
  if (rows.length <= MAX_VIEWS_PER_PLACE) return;
  const oldest = rows.sort((a, b) => a.createdAt.localeCompare(b.createdAt)).slice(0, rows.length - MAX_VIEWS_PER_PLACE).map((row) => row.id);
  db.delete(placeViews).where(inArray(placeViews.id, oldest)).run();
}

export function createPlace(input: { name: string; views: SurveyView[]; things: SurveyThing[]; now: string }): string {
  const id = newEntityId();
  db.transaction(() => {
    db.insert(entities)
      .values({ id, kind: "place", name: input.name, aliases: "[]", placeKind: "area", source: "inferred", scope: "household", sensitive: false, createdAt: input.now, updatedAt: input.now, hlc: nextHlc() })
      .run();
    for (const view of input.views) insertView(id, view, input.now);
    for (const thing of input.things) if (isCounted(thing.class)) insertThing(id, thing, NEW_THING_DEFAULTS.stability, NEW_THING_DEFAULTS.distinctiveness, 1, input.now);
    trimViews(id);
  });
  return id;
}

function isCounted(kind: ThingClass): boolean {
  return kind === "object" || kind === "text" || kind === "framed_picture" || kind === "window";
}

function loadThings(placeId: string): Array<PlaceThing & { detail: Detail }> {
  const out: Array<PlaceThing & { detail: Detail }> = [];
  for (const row of db.select().from(placeLandmarks).where(eq(placeLandmarks.placeId, placeId)).all()) {
    const detail = decode<Detail>(row.detailEncrypted);
    if (!detail) continue;
    out.push({
      id: row.id, label: detail.label, brand: detail.brand, class: row.class as ThingClass, bearing_deg: row.bearingDeg, stability: row.stability, distinctiveness: row.distinctiveness,
      times_seen: row.timesSeen, times_missed: row.timesMissed, detail,
    });
  }
  return out;
}

/** The known places with their views (only vectors from the survey's own model: a different model is a different space) and things. */
function loadCandidates(modelSha256s: Set<string>): PlaceCandidate[] {
  const places = db.select({ id: entities.id }).from(entities).where(and(eq(entities.kind, "place"), eq(entities.placeKind, "area"))).all();
  const out: PlaceCandidate[] = [];
  for (const place of places) {
    const rows = db.select().from(placeViews).where(eq(placeViews.placeId, place.id)).all().filter((row) => modelSha256s.has(row.modelSha256));
    const views = rows.map((row) => decode<number[]>(row.embeddingEncrypted)).filter((vector): vector is number[] => vector !== null);
    out.push({ id: place.id, views, things: loadThings(place.id) });
  }
  return out;
}

export interface MatchResult {
  verdict: "known" | "unsure" | "new";
  placeId: string | null;
  ranked: RankedPlace[];
}

export function matchSurvey(survey: Survey): MatchResult {
  const seen: SeenThing[] = survey.things.map((thing) => ({ label: thing.label, bearing_deg: thing.bearing_deg, class: thing.class, brand: thing.brand ?? null }));
  const ranked = rankPlaces({ views: survey.views.map((view) => view.vector), things: seen, yaws: survey.views.map((view) => view.yaw_deg) }, loadCandidates(new Set(survey.views.map((view) => view.model_sha256))));
  const verdict: Verdict = decide(ranked);
  return { verdict: verdict.verdict, placeId: verdict.id, ranked };
}

export interface SightingCounts {
  seen_again: number;
  added: number;
  dropped: number;
}

export function recordSighting(placeId: string, survey: Survey, now: string, options?: { offsetDeg?: number; looked?: number[]; onlyLabels?: string[] }): SightingCounts & { offsetDeg: number } {
  let known = loadThings(placeId);
  const labels = options?.onlyLabels?.map(canonicalPlaceLabel);
  if (labels) known = known.filter((thing) => labels.includes(canonicalPlaceLabel(thing.label)));
  const safeThings = survey.things.filter((thing) => !["person", "dog", "cat"].includes(canonicalPlaceLabel(thing.label)) && (!labels || labels.includes(canonicalPlaceLabel(thing.label))));
  const asSeen: SeenThing[] = safeThings.map((thing) => ({ label: thing.label, bearing_deg: thing.bearing_deg, class: thing.class, brand: thing.brand ?? null }));
  // Stored in the place's own bearings, whichever way the robot faced this time.
  // bearingOffset() returns robot minus room because it rotates observations back into the saved frame.
  // The per-device offset is room minus robot, so storage adds it and reads subtract it.
  const rawOffset = options?.offsetDeg ?? -bearingOffset(asSeen, known);
  const offset = rawOffset === 0 ? 0 : rawOffset;
  const roomRotation = -offset;
  const things = turnedBy(safeThings, roomRotation);
  const seen = turnedBy(asSeen, roomRotation);
  const looked = turnedBy((options?.looked ?? survey.views.map((view) => view.yaw_deg)).map((bearing_deg) => ({ bearing_deg })), roomRotation).map((one) => one.bearing_deg);
  const applyKnown = labels ? known.map((thing) => {
    const sameLabel = seen.find((candidate) => candidate.class === thing.class && canonicalPlaceLabel(candidate.label) === canonicalPlaceLabel(thing.label));
    return sameLabel ? { ...thing, bearing_deg: sameLabel.bearing_deg } : thing;
  }) : known;
  const result = applySighting(applyKnown, seen, now, looked);
  const before = new Map(known.map((thing) => [thing.id, thing]));
  let seenAgain = 0;
  db.transaction(() => {
    for (const thing of result.updated) {
      const previous = before.get(thing.id)!;
      const again = thing.times_seen > previous.times_seen;
      if (again) seenAgain++;
      const source = survey.things.find((one) => one.class === thing.class && canonicalPlaceLabel(one.label) === canonicalPlaceLabel(thing.label));
      const detail: Detail = {
        ...previous.detail,
        brand: thing.brand ?? source?.brand ?? previous.detail.brand,
        model: source?.model ?? previous.detail.model,
        color: source?.color ?? previous.detail.color,
        text: source?.text ?? previous.detail.text,
        guesses: [...previous.detail.guesses, ...(source?.guesses ?? []).filter((guess) => !previous.detail.guesses.some((old) => old.statement === guess.statement))],
        ...(source?.elevation_deg === undefined ? {} : { elevation_deg: source.elevation_deg }),
        ...(source?.source_id === undefined ? {} : { source_id: source.source_id }),
      };
      db.update(placeLandmarks)
        .set({ stability: thing.stability, timesSeen: thing.times_seen, timesMissed: thing.times_missed, bearingDeg: thing.bearing_deg, ...(again ? { lastSeenAt: now } : {}), detailEncrypted: encode(detail), updatedAt: now, hlc: nextHlc() })
        .where(eq(placeLandmarks.id, thing.id))
        .run();
    }
    if (AUTOMATIC_PLACE_AND_THING_RECORD_MERGING_ENABLED && result.dropped.length > 0) db.delete(placeLandmarks).where(inArray(placeLandmarks.id, result.dropped.map((thing) => thing.id))).run();
    for (const added of result.added) {
      const source = things.find((thing) => thing.label === added.label && thing.bearing_deg === added.bearing_deg && thing.class === added.class);
      if (source) insertThing(placeId, source, NEW_THING_DEFAULTS.stability, NEW_THING_DEFAULTS.distinctiveness, 1, now);
    }
    // A screen is not counted for matching a place, but where it stands is part of the room: its kind and bearing are kept, never what it shows (P1).
    const screensKnown = loadThings(placeId).filter((thing) => thing.class === "screen");
    for (const screen of things.filter((thing) => thing.class === "screen" && screenKind(thing.label) !== null)) {
      const same = screensKnown.find((one) => screenKind(one.label) === screenKind(screen.label) && bearingGap(one.bearing_deg, screen.bearing_deg) <= SAME_SCREEN_DEG);
      if (same) db.update(placeLandmarks).set({ bearingDeg: screen.bearing_deg, timesSeen: same.times_seen + 1, lastSeenAt: now, updatedAt: now, hlc: nextHlc() }).where(eq(placeLandmarks.id, same.id)).run();
      else insertThing(placeId, screen, NEW_THING_DEFAULTS.stability, NEW_THING_DEFAULTS.distinctiveness, 1, now);
    }
    if (!options) for (const view of survey.views) insertView(placeId, view, now);
    trimViews(placeId);
    db.update(entities).set({ updatedAt: now, hlc: nextHlc() }).where(eq(entities.id, placeId)).run();
  });
  return { seen_again: seenAgain, added: result.added.length, dropped: result.dropped.length, offsetDeg: offset };
}

/** How many of a place's known things this look would find again, once turned the way the look best fits. Reads only: nothing is written. */
export function thingsFoundAgain(placeId: string, things: SurveyThing[]): number {
  const known = loadThings(placeId);
  const seen: SeenThing[] = things.map((thing) => ({ label: thing.label, bearing_deg: thing.bearing_deg, class: thing.class, brand: thing.brand ?? null }));
  const result = applySighting(known, turnedBy(seen, bearingOffset(seen, known)), new Date().toISOString(), []);
  const before = new Map(known.map((thing) => [thing.id, thing.times_seen]));
  return result.updated.filter((thing) => thing.times_seen > (before.get(thing.id) ?? 0)).length;
}

/** The id a bot's own looks are kept under in each thing's record. */
export const robotSourceId = (deviceId: string): string => `source-robot-${deviceId.replace(/[^a-z0-9-]/g, "-").toLowerCase()}`;

/** The place a source last saw a thing in, read from the stored thing records (newest first). Null when it has none. */
export function lastPlaceSeenFrom(sourceId: string): { placeId: string; lastSeenAt: string } | null {
  const rows = db.select({ placeId: placeLandmarks.placeId, lastSeenAt: placeLandmarks.lastSeenAt, detailEncrypted: placeLandmarks.detailEncrypted }).from(placeLandmarks).all().sort((a, b) => b.lastSeenAt.localeCompare(a.lastSeenAt));
  for (const row of rows) if (decode<Detail>(row.detailEncrypted)?.source_id === sourceId) return { placeId: row.placeId, lastSeenAt: row.lastSeenAt };
  return null;
}

/** The kinds of screen the room map keeps a bearing for. A monitor keeps its own kind: a person sits at it, so it is not a television. */
export type ScreenKind = "tv" | "monitor" | "laptop" | "phone";
const SCREEN_KINDS: Record<string, ScreenKind> = { tv: "tv", "computer monitor": "monitor", laptop: "laptop", "cell phone": "phone", phone: "phone" };
export function screenKind(label: string): ScreenKind | null { return SCREEN_KINDS[canonicalPlaceLabel(label)] ?? null; }
/** Two sightings of one kind of screen closer than this are the same screen. */
const SAME_SCREEN_DEG = 25;
const bearingGap = (a: number, b: number): number => { const d = Math.abs(a - b) % 360; return d > 180 ? 360 - d : d; };

export interface RememberedScreen { thing: ScreenKind; bearingDeg: number; lastSeenAt: string; timesSeen: number }

/** Every screen of a place with its bearing in the place's frame, whichever look stored it (a survey keeps class `screen`, an ordinary picture
 * or a search keeps an object labeled tv). One screen seen by both is returned once, at its newest bearing. Oldest kinds first: tv, monitor, laptop, phone. */
export function rememberedScreens(placeId: string): RememberedScreen[] {
  const found: RememberedScreen[] = [];
  const rows = db.select().from(placeLandmarks).where(eq(placeLandmarks.placeId, placeId)).all().sort((a, b) => b.lastSeenAt.localeCompare(a.lastSeenAt));
  for (const row of rows) {
    const detail = decode<Detail>(row.detailEncrypted);
    const thing = detail && (row.class === "screen" || row.class === "object") ? screenKind(detail.label) : null;
    if (!thing) continue;
    if (found.some((one) => one.thing === thing && bearingGap(one.bearingDeg, row.bearingDeg) <= SAME_SCREEN_DEG)) continue;
    // A monitor was once stored as "tv". A later look that saw a monitor there and no television retires that record (rows are newest first).
    if (thing === "tv" && found.some((one) => one.thing === "monitor" && one.lastSeenAt > row.lastSeenAt && bearingGap(one.bearingDeg, row.bearingDeg) <= SAME_SCREEN_DEG)) continue;
    found.push({ thing, bearingDeg: row.bearingDeg, lastSeenAt: row.lastSeenAt, timesSeen: row.timesSeen });
  }
  const order: ScreenKind[] = ["tv", "monitor", "laptop", "phone"];
  return found.sort((a, b) => order.indexOf(a.thing) - order.indexOf(b.thing));
}

/** Most recently observed object bearing from any source, in the place's frame. */
export function rememberedBearing(placeId: string, label: string): number | null {
  const wanted = canonicalPlaceLabel(label);
  const rows = db.select().from(placeLandmarks).where(eq(placeLandmarks.placeId, placeId)).all();
  const matches = rows.flatMap((candidate) => {
    const detail = decode<Detail>(candidate.detailEncrypted);
    return candidate.class === "object" && !!detail && canonicalPlaceLabel(detail.label) === wanted ? [{ at: candidate.lastSeenAt, bearing: candidate.bearingDeg }] : [];
  }).sort((a, b) => b.at.localeCompare(a.at));
  return matches[0]?.bearing ?? null;
}

/** Most recently observed pitch of an object, kept with its encrypted landmark detail. */
export function rememberedElevation(placeId: string, label: string): number | null {
  const wanted = canonicalPlaceLabel(label);
  const rows = db.select().from(placeLandmarks).where(eq(placeLandmarks.placeId, placeId)).all();
  const matches = rows.flatMap((candidate) => {
    const detail = decode<Detail>(candidate.detailEncrypted);
    return candidate.class === "object" && !!detail && canonicalPlaceLabel(detail.label) === wanted && detail.elevation_deg !== undefined ? [{ at: candidate.lastSeenAt, elevation: detail.elevation_deg }] : [];
  }).sort((a, b) => b.at.localeCompare(a.at));
  return matches[0]?.elevation ?? null;
}

function thingKey(detail: Detail, kind: ThingClass): string {
  return `${kind}|${canonicalPlaceLabel(detail.label)}`;
}

/** Merge duplicate place entities, transferring views and landmarks and updating robots' process-local place references. */
/** The mean of every view's best match, for merging only. A survey's match uses the better half (sweepScore). */
function wholeViewScore(query: number[][], known: number[][]): number {
  return query.reduce((sum, view) => sum + Math.max(...known.map((other) => cosine(view, other))), 0) / query.length;
}

export function mergeDuplicatePlaces(): Array<{ survivor: string; removed: string }> {
  const merged: Array<{ survivor: string; removed: string }> = [];
  const places = db.select().from(entities).where(and(eq(entities.kind, "place"), eq(entities.placeKind, "area"))).all().sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  const candidates = places.map((place) => ({
    id: place.id,
    views: db.select().from(placeViews).where(eq(placeViews.placeId, place.id)).all().flatMap((row) => {
      const vector = decode<number[]>(row.embeddingEncrypted);
      return vector ? [{ modelSha256: row.modelSha256, vector }] : [];
    }),
    things: loadThings(place.id),
  }));
  for (let i = 0; i < places.length; i++) for (let j = i + 1; j < places.length; j++) {
    const a = places[i]!; const b = places[j]!;
    if (merged.some((pair) => pair.removed === a.id || pair.removed === b.id)) continue;
    if (a.source === "local" && b.source === "local" && a.name !== b.name) continue;
    const sharedModels = new Set(candidates[i]!.views.map((view) => view.modelSha256).filter((sha) => candidates[j]!.views.some((view) => view.modelSha256 === sha)));
    if (sharedModels.size === 0) continue;
    const viewsA = candidates[i]!.views.filter((view) => sharedModels.has(view.modelSha256)).map((view) => view.vector);
    const viewsB = candidates[j]!.views.filter((view) => sharedModels.has(view.modelSha256)).map((view) => view.vector);
    const scoreAtoB = rankPlaces({ views: viewsA, things: candidates[i]!.things }, [{ ...candidates[j]!, views: viewsB }])[0]?.score ?? 0;
    const scoreBtoA = rankPlaces({ views: viewsB, things: candidates[j]!.things }, [{ ...candidates[i]!, views: viewsA }])[0]?.score ?? 0;
    if (scoreAtoB < ACCEPT_SCORE || scoreBtoA < ACCEPT_SCORE) continue;
    // Merging cannot be undone, so every view must count: the better half alone would let absorbed views pull in a third room.
    if (wholeViewScore(viewsA, viewsB) < ACCEPT_SCORE || wholeViewScore(viewsB, viewsA) < ACCEPT_SCORE) continue;
    const survivor = a.source === "local" ? a : b.source === "local" ? b : a;
    const removed = survivor.id === a.id ? b : a;
    db.transaction(() => {
      const donorViews = db.select().from(placeViews).where(eq(placeViews.placeId, removed.id)).all();
      for (const view of donorViews) db.update(placeViews).set({ placeId: survivor.id }).where(eq(placeViews.id, view.id)).run();
      const keepByKey = new Map(loadThings(survivor.id).map((thing) => [thingKey(thing.detail, thing.class), thing.id]));
      for (const thing of loadThings(removed.id)) {
        const key = thingKey(thing.detail, thing.class);
        const keepId = keepByKey.get(key);
        if (keepId) {
          const keep = loadThings(survivor.id).find((row) => row.id === keepId)!;
          const detail = { ...keep.detail, brand: keep.detail.brand ?? thing.detail.brand, model: keep.detail.model ?? thing.detail.model, color: keep.detail.color ?? thing.detail.color, text: keep.detail.text ?? thing.detail.text, guesses: [...keep.detail.guesses, ...thing.detail.guesses.filter((g) => !keep.detail.guesses.some((x) => x.statement === g.statement))] };
          db.update(placeLandmarks).set({ stability: Math.max(keep.stability, thing.stability), distinctiveness: Math.max(keep.distinctiveness, thing.distinctiveness), timesSeen: keep.times_seen + thing.times_seen, timesMissed: Math.min(keep.times_missed, thing.times_missed), detailEncrypted: encode(detail) }).where(eq(placeLandmarks.id, keepId)).run();
          db.delete(placeLandmarks).where(eq(placeLandmarks.id, thing.id)).run();
        } else {
          db.update(placeLandmarks).set({ placeId: survivor.id }).where(eq(placeLandmarks.id, thing.id)).run();
          keepByKey.set(key, thing.id);
        }
      }
      trimViews(survivor.id);
      db.delete(entities).where(eq(entities.id, removed.id)).run();
      db.update(entities).set({ updatedAt: removed.updatedAt > survivor.updatedAt ? removed.updatedAt : survivor.updatedAt, hlc: nextHlc() }).where(eq(entities.id, survivor.id)).run();
    });
    merged.push({ survivor: survivor.id, removed: removed.id });
  }
  if (merged.length) {
    // Dynamic import would make this async; placeRoom exposes a callback-free synchronous redirect helper.
    for (const pair of merged) redirectCurrentPlace(pair.removed, pair.survivor);
  }
  return merged;
}

export interface PlaceSummary {
  id: string;
  name: string;
  views: number;
  updated_at: string;
  things: Array<{ id: string; label: string; class: ThingClass; brand: string | null; model: string | null; color: string | null; text: string | null; guesses: Guess[]; stability: number; times_seen: number; last_seen_at: string }>;
}

/** Everything the admin page shows. Fingerprints are never returned. */
export function listPlaces(): PlaceSummary[] {
  const out: PlaceSummary[] = [];
  for (const place of db.select().from(entities).where(and(eq(entities.kind, "place"), eq(entities.placeKind, "area"))).all()) {
    const lastSeen = new Map(db.select({ id: placeLandmarks.id, at: placeLandmarks.lastSeenAt }).from(placeLandmarks).where(eq(placeLandmarks.placeId, place.id)).all().map((row) => [row.id, row.at]));
    out.push({
      id: place.id, name: place.name, updated_at: place.updatedAt,
      views: db.select({ id: placeViews.id }).from(placeViews).where(eq(placeViews.placeId, place.id)).all().length,
      things: loadThings(place.id).map((thing) => ({ id: thing.id, label: thing.label, class: thing.class, brand: thing.detail.brand, model: thing.detail.model, color: thing.detail.color, text: thing.detail.text, guesses: thing.detail.guesses, stability: thing.stability, times_seen: thing.times_seen, last_seen_at: lastSeen.get(thing.id) ?? "" })),
    });
  }
  return out;
}

export function renamePlace(placeId: string, name: string): boolean {
  return db.update(entities).set({ name, source: "local", updatedAt: new Date().toISOString(), hlc: nextHlc() }).where(and(eq(entities.id, placeId), eq(entities.kind, "place"))).returning({ id: entities.id }).all().length > 0;
}

export function forgetThing(thingId: string): boolean {
  return db.delete(placeLandmarks).where(eq(placeLandmarks.id, thingId)).returning({ id: placeLandmarks.id }).all().length > 0;
}

export function forgetPlace(placeId: string): boolean {
  let removed = false;
  db.transaction(() => {
    db.delete(placeViews).where(eq(placeViews.placeId, placeId)).run();
    db.delete(placeLandmarks).where(eq(placeLandmarks.placeId, placeId)).run();
    removed = db.delete(entities).where(and(eq(entities.id, placeId), eq(entities.kind, "place"), eq(entities.placeKind, "area"))).returning({ id: entities.id }).all().length > 0;
  });
  return removed;
}

export function forgetAllPlaces(): void {
  for (const place of listPlaces()) forgetPlace(place.id);
  db.delete(placeViews).run();
  db.delete(placeLandmarks).run();
}
