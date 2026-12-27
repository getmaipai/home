// The curiosity loop (continual-learning design section 4, phase 5): an open guess becomes a check, scored `gain x feasibility - intrusion`,
// and a check runs at 0.3 or more. The checks, in order of cost: glance (a bot-neutral look request any sensor can serve), the hub's own
// model (under 0.7 counts as unknown), a words-only text lookup through the household's own search (6 a day), ask once per person per day
// when alone, and wait. Every outside effect is a dependency, so a test drives the real path with fixtures and no network.
//
// Privacy rules kept here, not left to the caller: a query is built only by lib/perception/outboundWords (one door for words that leave the
// home), never contains a person's name, and never exists for a private screen or for a child's activity. Budgets are kept on disk so a
// restart does not hand back the day's lookups.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { and, isNull } from "drizzle-orm";
import { db } from "@/db";
import { people } from "@/db/schema";
import { audienceBand, isGuestRole } from "@/lib/audience";
import { getHouseholdSettingValue } from "@/lib/settings";
import { dataDir } from "@/lib/paths";
import { buildOutboundQuery } from "@/lib/perception/outboundWords";
import { lookAtScreen, type ScreenVerdict } from "@/lib/perception/privateScreen";
import { rememberThing, type ThingFingerprint } from "@/lib/perception/thingMemory";

export const CURIOSITY_KEY = "learning.curiosity";
export const LOOKUPS_KEY = "learning.lookups";
export const curiosityOn = (): boolean => getHouseholdSettingValue(CURIOSITY_KEY) === true;
/** Owner decision 2026-12-24: unasked lookups are on by default (and only matter while curiosity is on). */
export const lookupsOn = (): boolean => getHouseholdSettingValue(LOOKUPS_KEY) !== false;

export const RUN_AT = 0.3;
export const LOOKUPS_PER_DAY = 6;
export const GLANCES_PER_SESSION = 3;
export const GLANCE_GAP_S = 300;
export const LOOK_HOLD_MS = 1500;
export const LOCAL_KNOWN_MIN = 0.7;
export const TITLE_MIN_SCORE = 0.8;
export const LOOKUP_TIMEOUT_MS = 20_000;

export type CheckName = "glance" | "local" | "lookup" | "ask" | "wait";
export interface Scored { check: CheckName; gain: number; feasibility: number; intrusion: number; score: number }

/** `gain x feasibility - intrusion`, clamped at 0 from below. A check runs at RUN_AT or more. */
export function scoreCheck(gain: number, feasibility: number, intrusion: number): number {
  return Math.max(0, Math.round((gain * feasibility - intrusion) * 1e6) / 1e6);
}

export type Moment = "idle" | "talking" | "addressed" | "quiet" | "call" | "held";
/** Intrusion: 0 when idle, 0.3 when people are talking, 1.0 when the robot is addressed, in quiet mode, on a call, or held. */
export function intrusionOf(moment: Moment): number {
  return moment === "idle" ? 0 : moment === "talking" ? 0.3 : 1;
}

export function pickCheck(options: Scored[]): Scored | null {
  const ok = options.filter((o) => o.check !== "wait" && o.score >= RUN_AT).sort((a, b) => b.score - a.score);
  return ok[0] ?? null;
}

/** A look request any sensor can serve: a robot with a camera, a fixed camera, a phone. The sender needs no knowledge of the robot's body. */
export interface LookRequest { id: string; target: { kind: "screen"; bearing_deg: number | null }; hold_ms: number; reason: "curiosity"; requested_at: string; device_id: string | null }
export interface LookResult { picture: Uint8Array }
export interface SearchRow { title: string; url: string; snippet: string | null }
export interface ReadLine { text: string; score?: number }

export interface CuriosityDeps {
  /** Where the screen is: a stored source for this device, or null when none is known (the glance is then infeasible). */
  screenSource(deviceId: string | null): { bearing_deg: number | null } | null;
  look(req: LookRequest): Promise<LookResult | null>;
  classify(picture: Uint8Array): Promise<ScreenVerdict>;
  readText(picture: Uint8Array): Promise<{ lines: ReadLine[]; language: string }>;
  local(question: string): Promise<{ answer: string | null; confidence: number }>;
  search(query: string): Promise<{ rows: SearchRow[] }>;
}

const unavailable: CuriosityDeps = {
  screenSource: () => null,
  look: async () => null,
  classify: async () => "unsure",
  readText: async () => ({ lines: [], language: "und" }),
  local: async () => ({ answer: null, confidence: 0 }),
  search: async (query) => {
    // The household's own search, as an adult would reach it. Imported late: the loop costs nothing while it is off.
    const { searchPickedWebSources } = await import("@/lib/packageHost");
    const found = await searchPickedWebSources({ args: { query, read_page: false }, band: "adult", role: "admin", spoken: false, temporary: false, searxOpts: { safeSearchLevel: "moderate", speakerBand: "adult", allowWikipediaFallback: false } as never });
    return { rows: found.rows.map((r) => ({ title: r.title, url: r.url ?? "", snippet: r.snippet ?? null })) };
  },
};
let deps: CuriosityDeps = unavailable;
export function setCuriosityDeps(d: Partial<CuriosityDeps> | null): void { deps = d ? { ...unavailable, ...d } : unavailable; }
export const curiosityDeps = (): CuriosityDeps => deps;

// ---- budgets kept on disk ----
interface Store { lookups: Array<{ at: string; day: string }>; asked: Array<{ person: string; day: string; fact: string }>; askedFacts: string[] }
const storeFile = () => join(dataDir, "learning-curiosity.json");
function load(): Store {
  try {
    if (existsSync(storeFile())) {
      const raw = { lookups: [], asked: [], askedFacts: [], ...JSON.parse(readFileSync(storeFile(), "utf8")) } as Store;
      const clean = { ...raw, lookups: raw.lookups.map(({ at, day }) => ({ at, day })) };
      if (JSON.stringify(clean) !== JSON.stringify(raw)) writeFileSync(storeFile(), JSON.stringify(clean));
      return clean;
    }
  } catch { /* a damaged file starts empty: the budget is a limit, not a record */ }
  return { lookups: [], asked: [], askedFacts: [] };
}
const save = (s: Store) => writeFileSync(storeFile(), JSON.stringify(s));
export function __resetCuriosityForTests(): void { try { writeFileSync(storeFile(), JSON.stringify({ lookups: [], asked: [], askedFacts: [] })); } catch { /* none */ } deps = unavailable; }
const dayOf = (iso: string) => iso.slice(0, 10);

export const lookupsToday = (nowIso: string): number => load().lookups.filter((l) => l.day === dayOf(nowIso)).length;
/** Lookup timestamps only, for the admin's count. The query is never retained. */
export const lookupLog = (): Array<{ at: string }> => load().lookups.map(({ at }) => ({ at }));

export function isAdultPerson(personId: string): boolean {
  const p = db.select().from(people).where(and(isNull(people.deletedAt))).all().find((x) => x.id === personId);
  return !!p && !isGuestRole(p.role) && audienceBand(p as never) === "adult";
}

/** A query may not carry any household member's name, whatever the caller thought it passed. */
export function carriesPersonName(query: string): boolean {
  const q = ` ${query.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ")} `;
  return db.select().from(people).where(isNull(people.deletedAt)).all().some((p) => p.displayName.trim().length > 1 && p.displayName.toLowerCase().split(/\s+/).some((w) => w.length > 1 && q.includes(` ${w} `)));
}

// ---- the checks ----
export interface Glance { verdict: ScreenVerdict; title: { text: string; score: number } | null }

const UI_WORDS = new Set(["paused", "pause", "resume", "options", "settings", "continue", "quit", "menu", "start", "load", "save", "exit", "new", "game", "play", "back", "yes", "no", "ok", "press", "any", "key", "loading", "profile", "accept", "cancel", "home", "main", "controls", "audio", "video"]);
/** The most title-like line of a media screen: one to five words, mostly letters, not a menu word. Null when nothing qualifies. */
export function titleFrom(lines: ReadLine[]): { text: string; score: number } | null {
  let best: { text: string; score: number } | null = null;
  for (const l of lines) {
    const text = l.text.trim().replace(/\s+/g, " ");
    const words = text.split(" ");
    if (words.length < 1 || words.length > 5 || text.length < 3 || text.length > 40) continue;
    if (words.every((w) => UI_WORDS.has(w.toLowerCase().replace(/[^\p{L}]/gu, "")))) continue;
    if (/\d{4,}|@|https?:/i.test(text)) continue;
    if ((text.match(/[\p{L}]/gu)?.length ?? 0) < text.replace(/\s/g, "").length * 0.8) continue;
    const score = l.score ?? 0;
    if (!best || score > best.score) best = { text, score };
  }
  return best;
}

/** One glance: ask any sensor to look at the screen for 1.5 s, sort the screen BEFORE reading it (private or unsure means nothing is read),
 * pick a title, and drop the picture. Nothing from a private screen survives this function except its verdict. */
export async function glance(sessionId: string, deviceId: string | null, now: string): Promise<Glance | null> {
  const source = deps.screenSource(deviceId);
  if (!source) return null;
  const req: LookRequest = { id: `look-${sessionId}-${now}`, target: { kind: "screen", bearing_deg: source.bearing_deg }, hold_ms: LOOK_HOLD_MS, reason: "curiosity", requested_at: now, device_id: deviceId };
  const got = await deps.look(req).catch(() => null);
  if (!got) return null;
  let read: ReadLine[] = [];
  const look = await lookAtScreen(got.picture, {
    classify: (p) => deps.classify(p),
    readText: async (p) => { const r = await deps.readText(p); read = r.lines; return { lines: r.lines.map((l) => ({ text: l.text })), language: r.language }; },
  });
  if (look.screen !== "media") return { verdict: look.screen, title: null };
  return { verdict: "media", title: titleFrom(read) };
}

const GENRES = ["space trading", "racing", "puzzle", "platformer", "role-playing", "strategy", "farming", "sports", "adventure", "shooter", "simulation", "sandbox", "fighting", "survival", "card"];
/** Two results that name the title and agree on a genre. Null when they do not agree: an unsettled answer is unknown, never a guess. */
export function agree(rows: SearchRow[], title: string): { genre: string; urls: string[] } | null {
  const t = title.toLowerCase();
  const hits = rows.filter((r) => `${r.title} ${r.snippet ?? ""}`.toLowerCase().includes(t));
  const votes = new Map<string, SearchRow[]>();
  for (const r of hits) {
    const text = `${r.title} ${r.snippet ?? ""}`.toLowerCase();
    for (const g of GENRES) if (text.includes(g)) votes.set(g, [...(votes.get(g) ?? []), r]);
  }
  const top = [...votes.entries()].sort((a, b) => b[1].length - a[1].length)[0];
  if (!top || top[1].length < 2) return null;
  return { genre: `${top[0]} game`, urls: top[1].slice(0, 2).map((r) => r.url) };
}

export type LookupOutcome =
  | { done: true; query: string; thingId: string | null; genre: string; urls: string[]; source: "local" | "lookup" }
  | { done: false; reason: "private" | "child" | "off" | "budget" | "unknown" | "name" | "none" };

/** A game has no picture to match, so its record carries a one-number placeholder no live vector can ever match (recall compares only the same model and dim). */
const NO_FINGERPRINT: ThingFingerprint = { model_id: "none", model_sha256: "0".repeat(64), dim: 1, embedding: [0] };

/** Local knowledge first, then (if allowed and in budget) a words-only lookup. `screen` must be "media": a title that came from anywhere else
 * never reaches a query. Remembers what was found as a thing record whose id the evidence cites as its `source_ref`. */
export async function findOut(input: { personId: string; title: string; screen: ScreenVerdict; now: string }): Promise<LookupOutcome> {
  if (!curiosityOn()) return { done: false, reason: "off" };
  if (input.screen !== "media") return { done: false, reason: "private" };
  if (!isAdultPerson(input.personId)) return { done: false, reason: "child" };
  const note = (genre: string, urls: string[], source: string) => { try { return rememberThing({ companion: null, kind: "game", model: input.title, source, at: input.now, fingerprint: NO_FINGERPRINT, facts: [`Title: ${input.title}`, `Genre: ${genre}`, ...urls.filter(Boolean).map((u) => `Page: ${u}`)] }); } catch { return null; } };
  // Local knowledge, always first. Under 0.7 counts as unknown.
  const known = await deps.local(`What kind of thing is "${input.title}"? Answer in four words or fewer, or say unknown.`).catch(() => ({ answer: null, confidence: 0 }));
  if (known.answer && known.confidence >= LOCAL_KNOWN_MIN) {
    const thing = note(known.answer, [], "learning:local_model");
    return { done: true, query: "", thingId: thing?.id ?? null, genre: known.answer, urls: [], source: "local" };
  }
  if (!lookupsOn()) return { done: false, reason: "off" };
  const query = buildOutboundQuery([{ kind: "title", text: input.title, screen: "media" }, { kind: "object", text: "video game" }]);
  if (!query) return { done: false, reason: "none" };
  if (carriesPersonName(query)) return { done: false, reason: "name" };
  const store = load();
  if (store.lookups.filter((l) => l.day === dayOf(input.now)).length >= LOOKUPS_PER_DAY) return { done: false, reason: "budget" };
  store.lookups.push({ at: input.now, day: dayOf(input.now) });
  save(store);
  const rows = await Promise.race([
    deps.search(query).then((r) => r.rows).catch(() => [] as SearchRow[]),
    new Promise<SearchRow[]>((res) => setTimeout(() => res([]), LOOKUP_TIMEOUT_MS)),
  ]);
  const agreed = agree(rows, input.title);
  if (!agreed) return { done: false, reason: "unknown" };
  const thing = note(agreed.genre, agreed.urls, "learning:lookup");
  return { done: true, query, thingId: thing?.id ?? null, genre: agreed.genre, urls: agreed.urls, source: "lookup" };
}

/** "Ask": a candidate fact, its person present and bound and nobody else there. Once per fact, and one spoken question per person per day. */
export function askOnce(input: { personId: string; factId: string; text: string; alone: boolean; sensitive?: boolean; now: string }): { say: string } | null {
  if (!curiosityOn() || !input.alone || input.sensitive || !isAdultPerson(input.personId)) return null;
  const s = load();
  const day = dayOf(input.now);
  if (s.askedFacts.includes(input.factId) || s.asked.some((a) => a.person === input.personId && a.day === day)) return null;
  s.asked.push({ person: input.personId, day, fact: input.factId });
  s.askedFacts.push(input.factId);
  save(s);
  return { say: input.text };
}
