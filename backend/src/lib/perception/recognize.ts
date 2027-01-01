// RECOG-01 (docs/design/recognition-service-2026-12-22.md): the one recognition call. Every consumer (Frigate ingest, chat, robots,
// agents) hands in a spec RecognitionRequest and a JPEG and gets a spec RecognitionResult. Checks run cheapest first: the source's own
// hints, the same-picture cache, the Stack's look, then faces on person boxes. The narration is a fixed template over the fields
// (narrate.ts), never model text. Nothing is written to disk or logged; the cache keeps a hash and detector boxes, never bytes, and
// never a name, so a gate always runs again for the next asker.
import { createHash } from "node:crypto";
import { RecognitionResult, type RecognitionResult as Result } from "@maipai/spec/gen/ts/recognition-result.js";
import type { RecognitionRequest } from "@maipai/spec/gen/ts/recognition-request.js";
import { getStackClient } from "@/lib/stackEngine";
import { narrate } from "@/lib/perception/narrate";
import { checkCarriers } from "@/lib/perception/carrier";
import type { AskPicture } from "@/lib/perception/logoMark";
import type { StackFoundObject } from "@/lib/stack/client";
import { canonicalPlaceLabel } from "@/lib/placeLabels";
import { DETECTABLE, directionOf, type Geometry, type Pose } from "@/lib/findThing";
import { priorFor } from "@/lib/placeLabels";

type Box = [number, number, number, number];
export type LookObject = { label: string; score: number; box: Box };
type Want = NonNullable<RecognitionRequest["context"]["want"]>[number];

export interface RecognizeDeps {
  /** The Stack's look: labels, scores and boxes as `[x1, y1, x2, y2]` fractions. */
  look(jpeg: Uint8Array, sourceId: string): Promise<LookObject[]>;
  /** Names of the faces the face check matched, in no particular order. */
  faces(jpeg: Uint8Array, sourceId: string): Promise<Array<{ personId: string; name: string }>>;
  /** The robot device id behind a source, for the default face check. */
  deviceIdOf(sourceId: string): string | null;
  /** Whether this request may hear names. */
  mayName(request: RecognitionRequest): boolean;
  now(): number;
  ask?: AskPicture;
  find?(jpeg: Uint8Array, queries: string[], minScore: number, sourceId: string): Promise<{ state: "ok"; objects: StackFoundObject[] } | { state: "unavailable" }>;
  geometry?: Geometry;
  pose?: Pose;
}

/** How long the same picture from the same source reuses the detector's boxes. */
export const SAME_PICTURE_MS = 30_000;
const VEHICLES: Record<string, Result["vehicles"][number]["type"]> = { car: "car", truck: "truck", bus: "other", motorcycle: "motorcycle", bicycle: "bicycle" };
const WHOLE: Box = [0, 0, 1, 1];
const lookCache = new Map<string, { at: number; objects: LookObject[] }>();
const unavailableFindRequests = new WeakSet<object>();
export function wasFindUnavailable(result: object): boolean { return unavailableFindRequests.has(result); }

/** Test hook: forget every cached look. */
export function __clearRecognizeCacheForTests(): void { lookCache.clear(); }

const clamp = (n: number) => Math.max(0, Math.min(1, n));
const area = (b: Box) => (b[2] - b[0]) * (b[3] - b[1]);

function wanted(request: RecognitionRequest, ...items: Want[]): boolean {
  const want = request.context.want;
  return !want || want.length === 0 || items.some((item) => want.includes(item));
}

/** The Stack's look reply into boxes: its `[x, y, w, h]` becomes `[x1, y1, x2, y2]`; stale and malformed entries are skipped. */
export function readLookObjects(raw: unknown): LookObject[] {
  const objects = raw && typeof raw === "object" ? (raw as { objects?: unknown }).objects : undefined;
  if (!Array.isArray(objects)) return [];
  return objects.flatMap((entry): LookObject[] => {
    if (!entry || typeof entry !== "object") return [];
    const o = entry as Record<string, unknown>;
    const b = o.box;
    if (o.stale === true || typeof o.label !== "string" || typeof o.score !== "number") return [];
    if (!Array.isArray(b) || b.length !== 4 || !b.every((x) => typeof x === "number")) return [];
    const [x, y, w, h] = b as number[];
    return [{ label: o.label, score: clamp(o.score), box: [clamp(x!), clamp(y!), clamp(x! + w!), clamp(y! + h!)] }];
  });
}

async function defaultLook(jpeg: Uint8Array, sourceId: string): Promise<LookObject[]> {
  const form = new FormData();
  form.append("image", new Blob([new Uint8Array(jpeg)], { type: "image/jpeg" }), "frame.jpg");
  form.append("source", sourceId);
  // Every detector class, so a door camera names cars, trucks and buses; a Stack without the option ignores it.
  form.append("vocabulary", "all");
  try { return readLookObjects(await getStackClient().look(form, { signal: AbortSignal.timeout(5_000) })); } catch { return []; }
}

function withDefaults(overrides: Partial<RecognizeDeps>): RecognizeDeps {
  const deviceIdOf = overrides.deviceIdOf ?? (() => null);
  return {
    look: overrides.look ?? defaultLook,
    faces: overrides.faces ?? (async (jpeg, sourceId) => {
      const id = sourceId.startsWith("source-robot-") ? deviceIdOf(sourceId) : null;
      if (!id) return [];
      // Loaded only when a face check runs: this module is also reached from chat's tool code for object looks (VISION-02c).
      const { recognizeFaces } = await import("@/lib/robotFaces");
      return (await recognizeFaces(jpeg, id)).names;
    }),
    deviceIdOf,
    mayName: overrides.mayName ?? ((r) => r.context.surface !== "agent"),
    now: overrides.now ?? Date.now,
    ask: overrides.ask,
    geometry: overrides.geometry,
    pose: overrides.pose,
    find: overrides.find ?? (async (jpeg, queries, minScore, sourceId) => {
      const form = new FormData();
      form.append("image", new Blob([new Uint8Array(jpeg)], { type: "image/jpeg" }), "frame.jpg");
      form.append("source", sourceId);
      form.append("queries", JSON.stringify(queries));
      form.append("min_score", String(minScore));
      const reply = await getStackClient().findObjects(form, { signal: AbortSignal.timeout(4_000) });
      return reply.state === "ok" ? { state: "ok", objects: reply.objects } : reply;
    }),
  };
}

function emptyResult(sourceId: string, at: number): Result {
  return { source_id: sourceId, at: new Date(at).toISOString(), objects: [], people: [], vehicles: [], packages: [], carriers: [], narration: "", confidence: 0, tiers: [], withheld: [] };
}

/** Recognize one picture. An empty `jpeg` runs on the hints alone. */
export async function recognize(request: RecognitionRequest, jpeg: Uint8Array, overrides: Partial<RecognizeDeps> = {}): Promise<Result> {
  const deps = withDefaults(overrides);
  const started = deps.now();
  const deadline = started + (request.context.deadline_ms ?? 2500);
  const open = () => deps.now() < deadline;
  const sourceId = request.source_id;
  const hints = request.hints;
  const result = emptyResult(sourceId, started);
  const hasPicture = jpeg.byteLength > 0;

  // A find is a single Stack look for the requested canonical labels. It bypasses the picture cache and every
  // face, carrier, package and narration path; the caller owns the one-shot picture lifecycle.
  if (hasPicture && request.context.want?.includes("find") && request.find) {
    const queries = request.find.queries.map((query) => canonicalPlaceLabel(query).toLowerCase()).map((query) => query === "television" ? "tv" : query === "sofa" ? "couch" : query);
    const target = queries[0] ?? "";
    const rivals = priorFor(target).rivals;
    const classTarget = DETECTABLE.has(target);
    let candidates: LookObject[] = [];
    if (classTarget && open()) {
      const t = deps.now();
      try { candidates = await deps.look(jpeg, sourceId); } catch { candidates = []; }
      result.tiers.push({ tier: 2, check: "objects", model: "stack-look", ms: Math.max(0, Math.round(deps.now() - t)) });
      const targetHits = candidates.filter((o) => canonicalPlaceLabel(o.label).toLowerCase() === target);
      if (targetHits.length && rivals.length && open()) {
        const found = await deps.find!(jpeg, [target, ...rivals], .1, sourceId);
        if (found.state === "unavailable") { /* the detector remains authoritative without rival evidence */ }
        else candidates = found.objects.map((o) => ({ label: o.query, score: o.score, box: o.box }));
      }
    } else if (!classTarget && open()) {
      const found = await deps.find!(jpeg, [target, ...rivals], .1, sourceId);
      if (found.state === "unavailable") { const parsed = RecognitionResult.parse(result); unavailableFindRequests.add(parsed); return parsed; }
      candidates = found.objects.map((o) => ({ label: o.query, score: o.score, box: o.box }));
    }
    const overlaps = (a: Box, b: Box) => { const x1=Math.max(a[0],b[0]), y1=Math.max(a[1],b[1]), x2=Math.min(a[2],b[2]), y2=Math.min(a[3],b[3]); const i=Math.max(0,x2-x1)*Math.max(0,y2-y1); return i / Math.max(1e-9, area(a)+area(b)-i); };
    for (const object of candidates) {
      const label0 = canonicalPlaceLabel(object.label).toLowerCase();
      const label = label0 === "television" ? "tv" : label0 === "sofa" ? "couch" : label0;
      if (label !== target) continue;
      const box: Box = [clamp(object.box[0]), clamp(object.box[1]), clamp(object.box[2]), clamp(object.box[3])];
      const rivalWins = candidates.some((other) => other !== object && rivals.includes(other.label.toLowerCase()) && overlaps(box, other.box) >= .5 && other.score > object.score);
      if (rivalWins) continue;
      const item: Result["objects"][number] = { label, score: clamp(object.score), box, query: target, verified_by: "detector" };
      if (deps.geometry && deps.pose) Object.assign(item, directionOf(box, deps.pose, deps.geometry));
      result.objects.push(item);
    }
    return RecognitionResult.parse(result);
  }

  // Tiers 1 and 2: the same picture from the same source reuses the detector's boxes; otherwise the Stack looks.
  let found: LookObject[] = [];
  if (hasPicture && wanted(request, "objects", "people", "faces", "vehicles", "plates", "carriers", "packages")) {
    const key = `${sourceId}:${createHash("sha1").update(jpeg).digest("hex")}`;
    const cached = lookCache.get(key);
    if (cached && started - cached.at < SAME_PICTURE_MS) {
      found = cached.objects;
      result.tiers.push({ tier: 1, check: "same picture", model: "cache", ms: 0 });
    } else if (open()) {
      const t = deps.now();
      try { found = await deps.look(jpeg, sourceId); } catch { found = []; }
      lookCache.set(key, { at: started, objects: found });
      for (const [k, v] of lookCache) if (started - v.at >= SAME_PICTURE_MS) lookCache.delete(k);
      result.tiers.push({ tier: 2, check: "objects", model: "stack-look", ms: Math.max(0, Math.round(deps.now() - t)) });
    }
  }
  for (const o of found) {
    const box: Box = [clamp(o.box[0]), clamp(o.box[1]), clamp(o.box[2]), clamp(o.box[3])];
    result.objects.push({ label: o.label, score: clamp(o.score), box });
    if (o.label === "person") result.people.push({ box, score: clamp(o.score), uniform: null, known: null, seen_before: false });
    const type = VEHICLES[o.label];
    if (type) result.vehicles.push({ type, box, score: clamp(o.score), carrier: null, plate: null });
  }

  // Tier 0: what the source already knew fills only what the picture did not show.
  if (hints) {
    let used = false;
    if (!found.length && hints.label) {
      const score = hints.score ?? 0.5;
      result.objects.push({ label: hints.label, score, box: WHOLE });
      if (hints.label === "person") result.people.push({ box: WHOLE, score, uniform: null, known: null, seen_before: false });
      const type = VEHICLES[hints.label];
      if (type) result.vehicles.push({ type, box: WHOLE, score, carrier: null, plate: null });
      used = true;
    }
    if (hints.plate && wanted(request, "plates", "vehicles")) {
      let vehicle = result.vehicles[0];
      if (!vehicle) {
        vehicle = { type: "car", box: WHOLE, score: hints.score ?? hints.plate.score, carrier: null, plate: null };
        result.vehicles.push(vehicle);
      }
      vehicle.plate = { text: hints.plate.text, score: hints.plate.score, known: hints.plate.known ?? null };
      used = true;
    }
    if (used) result.tiers.unshift({ tier: 0, check: "source hints", model: "hint", ms: 0 });
  }
  if (!wanted(request, "people", "faces")) result.people = [];
  if (!wanted(request, "vehicles", "plates")) result.vehicles = [];
  if (!wanted(request, "objects")) result.objects = [];

  // Tier 3: faces on person boxes, largest first. A request that may not hear names gets none, and says so.
  if (hasPicture && result.people.length && wanted(request, "people", "faces") && open()) {
    const t = deps.now();
    let names: Array<{ personId: string; name: string }> = [];
    try { names = await deps.faces(jpeg, sourceId); } catch { names = []; }
    result.tiers.push({ tier: 3, check: "faces", model: "yunet-sface", ms: Math.max(0, Math.round(deps.now() - t)) });
    if (names.length && !deps.mayName(request)) result.withheld.push("names withheld for this asker");
    else {
      result.people.sort((a, b) => area(b.box as Box) - area(a.box as Box));
      names.forEach((n, i) => {
        const known = { person_id: n.personId, name: n.name };
        const person = result.people[i];
        if (person) person.known = known;
        else result.people.push({ box: WHOLE, score: 1, uniform: null, known, seen_before: false });
      });
    }
  }

  // Tier 3: closed carrier and package questions on the largest person/vehicle crops.
  if (hasPicture && wanted(request, "carriers", "packages") && (result.people.length > 0 || result.vehicles.length > 0 || request.context.surface === "camera") && open()) {
    const t = deps.now();
    const personBoxes = result.people.map((p) => ({ label: "person", score: p.score, box: p.box as Box }));
    const vehicleBoxes = result.vehicles.map((v) => ({ label: v.type, score: v.score, box: (v.box ?? WHOLE) as Box }));
    const checked = await checkCarriers(jpeg, personBoxes, vehicleBoxes, deps.ask, (bytes, queries, minScore) => deps.find!(bytes, queries, minScore, sourceId));
    checked.uniforms.forEach((carrier, i) => { if (result.people[i]) result.people[i]!.uniform = carrier; });
    checked.vehicleCarriers.forEach((carrier, i) => { if (result.vehicles[i]) result.vehicles[i]!.carrier = carrier; });
    result.carriers.push(...checked.carriers);
    result.packages.push(...checked.packages);
    result.tiers.push({ tier: 3, check: "carrier", model: "vision-role", ms: Math.max(0, Math.round(deps.now() - t)) });
  }

  if (wanted(request, "narration")) {
    const place = hints?.zones?.[0] ?? sourceId.replace(/^source-/, "");
    const line = narrate(result, place);
    result.narration = line.line;
    result.confidence = line.confidence;
  }
  return RecognitionResult.parse(result);
}
