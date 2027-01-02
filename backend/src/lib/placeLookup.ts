// PLACE-05: brands read from a survey frame and looked up by words only (docs/design/place-memory-2026-12-15.md sections 3.4 and 4; RULES.md Place memory).
// During a survey frame, before any picture goes to the vision role, every person box and screen box is blacked out with sharp. The
// vision role answers strict JSON about label, brand and model; the answer is sanitized and merged into the survey's things. After a
// survey finishes, stored things that have a brand and no guess yet get at most three background lookups through Home's web search and
// its budget, built ONLY from sanitized brand, model and label words (P4). Logs carry counts and milliseconds only (P2).
import { eq } from "drizzle-orm";
import sharp from "sharp";
import { db } from "@/db";
import { people, placeLandmarks } from "@/db/schema";
import { complete, type LlmImagePart, type LlmMessage } from "@/lib/llm";
import { getHouseholdSettingValue } from "@/lib/settings";
import { listActivePeople } from "@/lib/access";
import { mayUse } from "@/lib/filter/pass";
import { trackBackgroundWork } from "@/lib/backgroundWork";
import { decryptSecret, encryptSecret } from "@/lib/secrets";
import { nextHlc } from "@/lib/hlc";
import type { Guess, SurveyThing } from "@/lib/placeMemory";
import type { ThingClass } from "@/lib/placeMatch";

/** The vision role that reads brands, the same role robotVision.ts writes its descriptions on. */
export const BRAND_READ_ROLE = "vision";
/** At most this many lookups are queued per finished survey. */
export const MAX_LOOKUPS_PER_SURVEY = 3;
const READ_TIMEOUT_MS = 20_000;
const READ_OPTIONS = { max_tokens: 400, temperature: 0.1, thinking: false, dropReasoning: true } as const;
const SCREEN_LABELS = new Set(["tv", "laptop", "monitor", "computer monitor", "cell phone"]);

/** The classes the vision role may name for one thing. Everything else falls back to object. */
const READ_CLASSES: ReadonlySet<ThingClass> = new Set(["object", "framed_picture", "mirror", "window", "screen"]);

/** One thing the vision role read off the masked picture. Free text never rides along: only these fields. */
export interface ReadThing {
  label: string;
  brand: string | null;
  model: string | null;
  /** PLACE-06a: what kind of thing it is, so screens, framed pictures, mirrors and windows can be told apart. Defaults to object. */
  class?: ThingClass;
  /** PLACE-06a: where it sat in the frame, as fractions (x1 y1 x2 y2), used to mask it before the fingerprint. */
  box?: number[];
}

type CompleteFn = typeof import("@/lib/llm").complete;
type SearchFn = (actor: import("@/types").PersonRow, args: unknown) => Promise<{ text: string; rows: Array<{ title: string; url: string | null }> }>;

interface LookupDeps {
  complete: CompleteFn;
  search: SearchFn;
}

/** A thing is searched at most once while Home runs, even when the search found nothing. */
const lookedUp = new Set<string>();

let depsForTests: LookupDeps | null = null;
/** Test seam: replace the vision-role call and the web search. Null restores the real ones. */
export function __setPlaceLookupDepsForTests(deps: LookupDeps | null): void {
  depsForTests = deps;
}

const READ_SYSTEM = [
  "You read brands and models off one camera picture of a room, for a home inventory.",
  "Look for doors, windows, and ceiling lights or fans as well as other objects.",
  "Answer with strict JSON only, no markdown and no prose: an array named things, each object having exactly the keys label (a short noun like printer or safe), brand (the maker's name or null), model (the model name or null) and box (four numbers x1 y1 x2 y2 between 0 and 1).",
  "Give every entry a key class holding one of object, framed_picture, mirror, window or screen.",
  "A screen, a framed picture, a mirror or a window gets brand null and model null.",
  "Never read screens. Never read paper, mail, documents or medicine labels. Never write anything naming a person, and never include a person entry: nobody in a picture is described.",
  "Keep brand and model to letters, digits, spaces and hyphens, at most 40 characters each. No emails, addresses, phone numbers or personal names anywhere.",
].join(" ");

/** Black out every person box and screen box before the picture goes to the vision role (P3). Boxes are fractions of the frame. */
export async function maskBoxes(jpeg: Uint8Array, boxes: number[][], width: number, height: number): Promise<Uint8Array> {
  const overlays = boxes
    .map((box) => ({ box, left: Math.round(box[0]! * width), top: Math.round(box[1]! * height), right: Math.round(box[2]! * width), bottom: Math.round(box[3]! * height) }))
    .filter((one) => one.right > one.left && one.bottom > one.top)
    .map((one) => ({
      input: Buffer.from(`<svg width="${one.right - one.left}" height="${one.bottom - one.top}"><rect width="100%" height="100%" fill="#000000"/></svg>`),
      left: Math.max(0, one.left),
      top: Math.max(0, one.top),
    }));
  if (overlays.length === 0) return jpeg;
  return new Uint8Array(await sharp(jpeg).composite(overlays).jpeg({ quality: 90 }).toBuffer());
}

/** Letters, digits, spaces and hyphens only, collapsed and capped at 40 characters. Null when nothing is left. */
export function sanitizeField(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const clean = value.replace(/[^A-Za-z0-9 -]/g, "").replace(/\s+/g, " ").trim().slice(0, 40).trim();
  return clean || null;
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PHONE_RE = /^\+?[\d][\d\s()-]{5,}$/;
const ADDRESS_RE = /^\d+\s+[A-Za-z][A-Za-z\s-]+(\s+(street|st|avenue|ave|road|rd|lane|ln|drive|dr|way|boulevard|blvd))?$/i;

/** True when the value looks like an email, a street address or a phone number rather than a brand word. Checked before any
 * sanitizing strips the punctuation that gives these shapes away. */
export function looksContactLike(value: string): boolean {
  return EMAIL_RE.test(value) || PHONE_RE.test(value) || ADDRESS_RE.test(value);
}

/** The household members' own names, so a read that echoes one is dropped instead of stored. */
function memberNames(): Set<string> {
  return new Set(listActivePeople().map((person) => person.displayName.trim().toLowerCase()).filter(Boolean));
}

/** Drop anything that looks like an email, address, phone number or a household member's name. The contact check runs on the raw value,
 * before sanitizing strips the punctuation that marks these shapes. */
function dropPersonal(raw: unknown, names: Set<string>): string | null {
  const value = sanitizeField(raw);
  if (!value) return null;
  if (typeof raw === "string" && looksContactLike(raw.trim())) return null;
  const lowered = value.toLowerCase();
  for (const name of names) if (name.length >= 3 && lowered === name) return null;
  return value;
}

/** Four finite numbers between 0 and 1, or null when the entry has no usable box. */
function asBox(value: unknown): number[] | null {
  if (!Array.isArray(value) || value.length !== 4) return null;
  const nums = value as unknown[];
  if (!nums.every((one) => typeof one === "number" && Number.isFinite(one) && one >= 0 && one <= 1)) return null;
  return nums as number[];
}

/** Parse the vision role's strict JSON answer into clean ReadThings. A bad answer is an empty list, never an error. */
export function parseReadAnswer(text: string, names: Set<string>): ReadThing[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text.replace(/^```(?:json)?\s*/i, "").replace(/```\s*$/, "").trim());
  } catch {
    return [];
  }
  const raw = Array.isArray(parsed) ? parsed : (parsed as { things?: unknown })?.things;
  if (!Array.isArray(raw)) return [];
  const out: ReadThing[] = [];
  for (const entry of raw) {
    const one = entry as { label?: unknown; brand?: unknown; model?: unknown; class?: unknown; box?: unknown };
    const label = sanitizeField(one.label);
    if (!label || !/^[A-Za-z][A-Za-z0-9 -]*$/.test(label)) continue;
    const klass: ThingClass = READ_CLASSES.has(one.class as ThingClass) ? (one.class as ThingClass) : "object";
    // A screen, framed picture, mirror or window carries no maker and no model.
    const brand = klass === "object" ? dropPersonal(one.brand, names) : null;
    const model = klass === "object" ? dropPersonal(one.model, names) : null;
    const box = asBox(one.box);
    out.push({ label, brand, model, class: klass, ...(box ? { box } : {}) });
  }
  return out;
}

/** Ask the vision role for strict JSON about the things in one masked frame. Any failure is a plain null: the survey still works. */
export async function readBrands(maskedJpeg: Uint8Array, given?: LookupDeps): Promise<ReadThing[] | null> {
  const deps = given ?? depsForTests;
  try {
    const image: LlmImagePart = { id: "survey-frame", name: "camera", url: `data:image/jpeg;base64,${Buffer.from(maskedJpeg).toString("base64")}`, reservedTokens: 1500 };
    const messages: LlmMessage[] = [
      { role: "system", content: READ_SYSTEM },
      { role: "user", content: "Read the brands and models in this picture.", images: [image] },
    ];
    const run = deps?.complete ?? complete;
    const result = await run(BRAND_READ_ROLE, messages, { ...READ_OPTIONS, timeoutMs: READ_TIMEOUT_MS });
    if (!result.ok) return null;
    return parseReadAnswer(result.value.text, memberNames());
  } catch {
    return null;
  }
}

function overlap(a: number[], b: number[]): number {
  const ix = Math.max(0, Math.min(a[2]!, b[2]!) - Math.max(a[0]!, b[0]!));
  const iy = Math.max(0, Math.min(a[3]!, b[3]!) - Math.max(a[1]!, b[1]!));
  const inter = ix * iy;
  const areaA = Math.max(0, a[2]! - a[0]!) * Math.max(0, a[3]! - a[1]!);
  const areaB = Math.max(0, b[2]! - b[0]!) * Math.max(0, b[3]! - b[1]!);
  const union = areaA + areaB - inter;
  return union > 0 ? inter / union : 0;
}

/** Merge what the vision role read into the survey's things: by overlapping box first, then by matching label. A read whose label is
 * not among the detector's things becomes a thing too (a 3d printer, a safe, a microphone). */
export function mergeReadIntoThings(things: SurveyThing[], read: ReadThing[], boxes: Map<string, number[]>): SurveyThing[] {
  const merged = [...things];
  for (const one of read) {
    const key = `${one.label}|${one.brand ?? ""}|${one.model ?? ""}`;
    const box = boxes.get(key);
    const target = (box ? merged.find((thing) => {
      if (thing.label !== one.label) return false;
      const other = boxes.get(`${thing.label}|${thing.brand ?? ""}|${thing.model ?? ""}`);
      return other !== undefined && overlap(box, other) > 0.3;
    }) : undefined)
      ?? merged.find((thing) => thing.label.toLowerCase() === one.label.toLowerCase());
    if (target) {
      if (one.class && one.class !== "object") target.class = one.class;
      if (one.brand && !target.brand) target.brand = one.brand;
      if (one.model && !target.model) target.model = one.model;
      continue;
    }
    merged.push({ label: one.label, class: one.class ?? "object", bearing_deg: 0, brand: one.brand, model: one.model });
  }
  return merged;
}

/** The query is built ONLY from sanitized brand, model and label words (P4): no picture, crop, bearing, room name or person. */
export function buildQuery(thing: Pick<SurveyThing, "label" | "brand" | "model">): string {
  const words = [sanitizeField(thing.brand), sanitizeField(thing.model), ...(sanitizeField(thing.label) ?? "").split(" ")].filter((word): word is string => typeof word === "string" && word.length > 0 && !looksContactLike(word));
  return [...new Set(words.map((word) => word.toLowerCase()))].join(" ").slice(0, 120).trim();
}

interface StoredDetail {
  label: string;
  brand: string | null;
  model: string | null;
  color: string | null;
  text: string | null;
  guesses: Guess[];
}

function decodeDetail(value: string): StoredDetail | null {
  try {
    return JSON.parse(decryptSecret(value)) as StoredDetail;
  } catch {
    return null;
  }
}

function encodeDetail(value: StoredDetail): string {
  return encryptSecret(JSON.stringify(value));
}

/** Whether web search is allowed for the household right now: a SearXNG instance is configured and the web side is not switched off. */
export function webSearchAllowed(): boolean {
  const url = getHouseholdSettingValue("search.searxng_url");
  if (typeof url !== "string" || url.length === 0) return false;
  return getHouseholdSettingValue("search.source_mode.web") !== "offline";
}

/** Turn one search's rows into a guess worded as a guess, with confidence, basis, audience and source urls. No rows means no guess. */
export function guessFromRows(query: string, rows: Array<{ title: string; url: string | null }>, thing: Pick<SurveyThing, "label" | "brand" | "model">): Guess | null {
  const usable = rows.filter((row) => row.url).slice(0, 3);
  if (usable.length === 0) return null;
  const identity = [sanitizeField(thing.brand), sanitizeField(thing.model)].filter(Boolean).join(" ").trim();
  const statement = identity ? `Likely ${identity} (${sanitizeField(thing.label) ?? thing.label})` : `Likely a ${sanitizeField(thing.label) ?? thing.label}`;
  return {
    statement,
    confidence: Math.min(0.9, 0.5 + 0.1 * usable.length),
    basis: [`web search: ${query}`],
    audience: "household",
    source_urls: usable.map((row) => row.url!),
  };
}

/** Queue the after-survey lookups in the background (never delays the response): at most three per survey, one ever per thing, only
 * where web search is allowed for the household. The answer is stored on the thing as a guess. */
export function queueLookups(placeId: string, things: SurveyThing[], personId: string | null, deps?: LookupDeps): void {
  const candidates = things
    .filter((thing) => thing.class === "object" && thing.brand && thing.brand.trim().length > 0 && !(thing.guesses?.length))
    .slice(0, MAX_LOOKUPS_PER_SURVEY);
  if (candidates.length === 0) return;
  const started = Date.now();
  const job = trackBackgroundWork((async () => {
    if (!webSearchAllowed()) return;
    const actor = personId ? db.select().from(people).where(eq(people.id, personId)).get() : null;
    if (!actor || !mayUse(actor, "websearch")) return;
    const run = deps?.search ?? depsForTests?.search ?? (async (person, args) => await (await import("@/lib/packageHost")).householdSearch({ actor: person, args, webOnly: true }) as { text: string; rows: Array<{ title: string; url: string | null }> });
    let done = 0;
    for (const thing of candidates) {
      const rows = db.select({ id: placeLandmarks.id, detailEncrypted: placeLandmarks.detailEncrypted }).from(placeLandmarks).where(eq(placeLandmarks.placeId, placeId)).all();
      const match = rows.map((row) => ({ row, detail: decodeDetail(row.detailEncrypted) })).find((one) => one.detail && one.detail.label === thing.label && one.detail.brand === (thing.brand ?? null) && one.detail.guesses.length === 0);
      if (!match || lookedUp.has(match.row.id)) continue;
      lookedUp.add(match.row.id);
      const query = buildQuery(thing);
      if (!query) continue;
      try {
        const found = await run(actor, { query, kind: "product" });
        const guess = guessFromRows(query, found.rows ?? [], thing);
        if (!guess) continue;
        const stored = match.detail!;
        const detail: StoredDetail = { ...stored, guesses: [...stored.guesses, guess] };
        db.update(placeLandmarks).set({ detailEncrypted: encodeDetail(detail), updatedAt: new Date().toISOString(), hlc: nextHlc() }).where(eq(placeLandmarks.id, match.row.id)).run();
        done++;
      } catch {
        // A failed lookup is skipped quietly; the thing simply keeps no guess.
      }
    }
    // Counts and milliseconds only (P2).
    console.info(`[place-lookup] candidates=${candidates.length} done=${done} ms=${Date.now() - started}`);
  })().catch(() => undefined));
  void job;
}
