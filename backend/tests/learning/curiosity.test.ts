// CL-CURIOSITY (continual-learning phase 5, tests T7 to T9, T11 to T13, T15, T17, T21 of the design's test plan). Each test enters through the
// activity observer the way a sensor report does, with fixture pictures and fixture search results, and asserts on the stored records, the
// look requests, the outbound query text and the thing record. Synthetic data only; personas from the roster. The household's search and the
// screen reader are stubs: no network, no model.
import { beforeEach, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { memoryRecords, people } from "@/db/schema";
import { TestClient } from "../client";
import { resetDb } from "../reset-db";
import { __resetSettingsCacheForTests, setHouseholdSettingValue } from "@/lib/settings";
import { learnedRows, recordEvidence } from "@/lib/learning/evidenceWriter";
import { resetWorkingMemory } from "@/lib/learning/fastLoop";
import { activitySession, observeActivity, observeScreenText, resetActivitySessions, screenQuestionChecks, whatAmIPlaying, type ActivityObservation } from "@/lib/learning/activity";
import { __resetCuriosityForTests, findOut, intrusionOf, LOOKUPS_PER_DAY, lookupLog, lookupsToday, scoreCheck, setCuriosityDeps, type LookRequest, type SearchRow } from "@/lib/learning/curiosity";
import { listFacts, markWrong, notThisPerson } from "@/lib/learning/toldFacts";
import { listThings } from "@/lib/perception/thingMemory";
import type { PersonRow } from "@/types";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { dataDir } from "@/lib/paths";

let client: TestClient;
let oliver: PersonRow;
let marlow: PersonRow;
let pippa: PersonRow;
let willow: PersonRow;
let admin: PersonRow;

// Fixture pictures: the first byte says which scene the camera "saw".
const GAMEPLAY = new Uint8Array([3]);
const PAUSE_MENU = new Uint8Array([1]);
const MAIL = new Uint8Array([2]);
const MAIL_TEXT = ["Dear Oliver, your account 4417 8832 is overdue", "From: bank@example.com", "Reply"];
const T0 = "2026-12-24T20:02:10Z";
const at = (base: string, sec: number) => new Date(Date.parse(base) + sec * 1000).toISOString();

let scenes: Uint8Array[] = [];
let looks: LookRequest[] = [];
let queries: string[] = [];
let titles: Record<number, string> = {};
let readCalls = 0;
let localCalls = 0;
const rowsFor = (title: string, genre = "space trading"): SearchRow[] => [
  { title: `${title} - ${genre} game for PC`, url: "https://example.com/a", snippet: `${title} is a ${genre} game about trading between stars.` },
  { title: `${title} (video game)`, url: "https://example.com/b", snippet: `A ${genre} game.` },
  { title: "Something else", url: "https://example.com/c", snippet: null },
];

function fixtureDeps(over: Record<string, unknown> = {}) {
  setCuriosityDeps({
    screenSource: () => ({ bearing_deg: -40 }),
    look: async (req) => { looks.push(req); return { picture: scenes.shift() ?? GAMEPLAY }; },
    classify: async (p) => (p[0] === 2 ? "private" : "media"),
    readText: async (p) => {
      readCalls += 1;
      if (p[0] === 1) return { lines: [{ text: "PAUSED", score: 0.9 }, { text: titles[1] ?? "Star Harbor", score: 0.88 }, { text: "Resume", score: 0.9 }, { text: "Options", score: 0.9 }], language: "en" };
      if (p[0] === 2) return { lines: MAIL_TEXT.map((text) => ({ text, score: 0.9 })), language: "en" };
      return { lines: [{ text: "SCORE 120", score: 0.9 }], language: "en" };
    },
    local: async () => { localCalls += 1; return { answer: null, confidence: 0.3 }; },
    search: async (q) => { queries.push(q); const t = q.replace(/ video game$/, ""); return { rows: rowsFor(t) }; },
    ...over,
  });
}

const obs = (base: string, sec: number, over: Partial<ActivityObservation> = {}): ActivityObservation => ({ personId: oliver.id, activity: "game_controller", score: 0.86, identity: "two_signal", live: true, encounterId: `e-${base.slice(0, 10)}`, deviceId: "robot-1", at: at(base, sec), sourceId: `s-${base}-${sec}`, ...over });
/** One sensor sample every 10 s for `seconds`, through the real observer. Returns what each call did. */
async function play(base: string, seconds: number, over: Partial<ActivityObservation> = {}) {
  const out: Array<{ sec: number; did: string[]; ignored?: string }> = [];
  for (let sec = 0; sec <= seconds; sec += 10) { const r = await observeActivity(obs(base, sec, over)); out.push({ sec, did: r.did, ignored: r.ignored }); }
  return out;
}
const fact = (personId: string, type: "activity_event" | "hobby", text: string) => learnedRows(personId, type).find((r) => r.text === text);
const everything = () => JSON.stringify(db.select().from(memoryRecords).all().map((m) => [m.text, m.confidenceEvidence]));

beforeEach(async () => {
  resetDb(); resetWorkingMemory(); resetActivitySessions(); __resetCuriosityForTests();
  scenes = []; looks = []; queries = []; titles = {}; readCalls = 0; localCalls = 0;
  client = new TestClient();
  expect((await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" })).status).toBe(201);
  for (const [name, role] of [["Oliver", "adult"], ["Marlow", "adult"], ["Pippa", "child"], ["Willow", "guest"]] as const) await client.post("/api/people", { displayName: name, role, secret: "adultpin1" });
  const by = (n: string) => db.select().from(people).where(eq(people.displayName, n)).get()! as PersonRow;
  oliver = by("Oliver"); marlow = by("Marlow"); pippa = by("Pippa"); willow = by("Willow"); admin = by("Sage");
  for (const k of ["learning.enabled", "learning.curiosity", "perception.thing_memory"]) expect(setHouseholdSettingValue(k, true).ok).toBe(true);
  __resetSettingsCacheForTests();
  fixtureDeps();
});

describe("scoring and budgets (design: gain x feasibility - intrusion)", () => {
  test("the controller example scores 0.44 and runs; talking people make it 0.24, which does not", () => {
    expect(scoreCheck(0.6, 0.9, 0.1)).toBeCloseTo(0.44, 2);
    expect(intrusionOf("idle")).toBe(0); expect(intrusionOf("talking")).toBe(0.3); expect(intrusionOf("addressed")).toBe(1);
    const open = { glances: 0, lastGlanceMs: null, private: false, title: null, deviceId: "robot-1" };
    expect(screenQuestionChecks(open, 0, "idle").find((c) => c.check === "glance")!.score).toBeGreaterThanOrEqual(0.3);
    expect(screenQuestionChecks(open, 0, "talking").find((c) => c.check === "glance")!.score).toBeLessThan(0.3);
    expect(screenQuestionChecks(open, 0, "addressed").find((c) => c.check === "glance")!.score).toBe(0);
  });
  test("3 glances per session, one per 5 minutes; no screen source means no glance", () => {
    const base = { private: false, title: null, deviceId: "robot-1" };
    expect(screenQuestionChecks({ ...base, glances: 1, lastGlanceMs: 0 }, 299_000, "idle")[0]!.score).toBe(0);
    expect(screenQuestionChecks({ ...base, glances: 1, lastGlanceMs: 0 }, 300_000, "idle")[0]!.score).toBeGreaterThan(0.3);
    expect(screenQuestionChecks({ ...base, glances: 3, lastGlanceMs: 0 }, 9_000_000, "idle")[0]!.score).toBe(0);
    setCuriosityDeps({ screenSource: () => null });
    expect(screenQuestionChecks({ ...base, glances: 0, lastGlanceMs: null }, 0, "idle")[0]!.score).toBe(0);
  });
  test("everything is off by default: no evidence, no look", async () => {
    setHouseholdSettingValue("learning.curiosity", false); __resetSettingsCacheForTests();
    await play(T0, 700);
    expect(looks).toHaveLength(0); expect(queries).toHaveLength(0);
    expect(fact(oliver.id, "activity_event", "Played video games.")?.row.beliefStatus).toBe("confirmed"); // the plain activity event needs only learning.enabled
    setHouseholdSettingValue("learning.enabled", false); __resetSettingsCacheForTests(); resetActivitySessions();
    const r = await observeActivity(obs("2026-12-25T20:00:00Z", 100));
    expect(r.ignored).toBe("learning is off");
  });
});

describe("T7: Oliver and the controller, Dec 24", () => {
  test("glance within 90 s, a title read on the second glance, a words-only lookup, a thing record, an answer at 20:20", async () => {
    scenes = [GAMEPLAY, PAUSE_MENU];
    const run = await play(T0, 600); // 20:02:10 to 20:12:10
    // First glance within 90 s of the controller appearing, and it read nothing worth keeping.
    expect(looks).toHaveLength(2);
    expect(Date.parse(looks[0]!.requested_at) - Date.parse(T0)).toBeLessThanOrEqual(90_000);
    expect(looks[0]).toMatchObject({ target: { kind: "screen", bearing_deg: -40 }, hold_ms: 1500, reason: "curiosity" });
    // The second glance is five minutes after the first.
    expect(Date.parse(looks[1]!.requested_at) - Date.parse(looks[0]!.requested_at)).toBe(300_000);
    const glance2 = run.find((r) => r.did.some((d) => d.startsWith("title:")))!;
    expect(glance2.did).toContain("title:Star Harbor");
    // The lookup went out in the same call as the read (within 10 s), through the household's search, words only.
    expect(glance2.did.some((d) => d.startsWith("lookup:"))).toBe(true);
    expect(queries).toEqual(["Star Harbor video game"]);
    expect(queries[0]!.toLowerCase()).not.toContain("oliver");
    expect(lookupLog()).toHaveLength(1);
    expect(lookupLog()[0]).toHaveProperty("at");
    expect(JSON.stringify(lookupLog())).not.toContain("Star Harbor");
    expect(readFileSync(join(dataDir, "learning-curiosity.json"), "utf8")).not.toContain("Star Harbor");
    // Local knowledge was asked first and counted unknown (0.3 is under 0.7).
    expect(localCalls).toBe(1);
    // The thing record: kind game, title, genre, two page addresses, with its date, and the evidence cites it.
    const things = listThings();
    expect(things).toHaveLength(1);
    expect(things[0]!.kind).toBe("game");
    expect(things[0]!.facts.map((f) => f.text)).toEqual(["Title: Star Harbor", "Genre: space trading game", "Page: https://example.com/a", "Page: https://example.com/b"]);
    expect(things[0]!.provenance.at).toBe(glance2.sec === undefined ? "" : at(T0, glance2.sec));
    const titled = fact(oliver.id, "activity_event", "Played Star Harbor.")!;
    expect(titled.row.beliefStatus).toBe("confirmed");
    expect(titled.row.origin).toBe("looked_up");
    expect(titled.evidence.find((e) => e.kind === "lookup")!.source_ref).toBe(things[0]!.id);
    // Ten minutes: the plain event is confirmed; the hobby is only a guess (design: 0.38, seen_once).
    expect(fact(oliver.id, "activity_event", "Played video games.")!.row.beliefStatus).toBe("confirmed");
    const hobby = fact(oliver.id, "hobby", "Plays video games.")!;
    expect(hobby.row.beliefStatus).toBe("seen_once");
    expect(hobby.row.factConfidence).toBeCloseTo(0.38, 2);
    // No picture, no screen text and no pause-menu words were kept anywhere.
    expect(everything()).not.toContain("PAUSED"); expect(everything()).not.toContain("Resume");
    // 20:20: "Do you know what I'm playing?" is answered at once with the title.
    expect(whatAmIPlaying(oliver.id, Date.parse("2026-12-24T20:20:00Z"))!.say).toBe("Star Harbor. I looked it up, it's a space trading game.");
  });
  test("a screen read pushed by a sensor takes the same path", async () => {
    await play(T0, 70);
    const r = await observeScreenText({ personId: oliver.id, picture: PAUSE_MENU, at: at(T0, 75) });
    expect(r).toEqual({ verdict: "media", title: "Star Harbor" });
    expect(queries).toEqual(["Star Harbor video game"]);
  });
  test("a lookup the model's own knowledge answers sends nothing out", async () => {
    scenes = [PAUSE_MENU];
    fixtureDeps({ local: async () => ({ answer: "space trading game", confidence: 0.9 }) });
    await play(T0, 80);
    expect(queries).toHaveLength(0);
    expect(listThings()[0]!.facts.map((f) => f.text)).toContain("Genre: space trading game");
  });
  test("results that do not agree are unknown, not a guess", async () => {
    scenes = [PAUSE_MENU];
    fixtureDeps({ search: async (q: string) => { queries.push(q); return { rows: [{ title: "Star Harbor", url: "https://example.com/x", snippet: "a game" }] }; } });
    const run = await play(T0, 80);
    expect(run.flatMap((r) => r.did)).toContain("unknown:unknown");
    expect(listThings()).toHaveLength(0);
    expect(fact(oliver.id, "activity_event", "Played Star Harbor.")!.evidence.some((e) => e.kind === "lookup")).toBe(false);
  });
});

describe("T8: a 40 second hold", () => {
  test("no glance, no evidence, nothing kept", async () => {
    const run = await play(T0, 40);
    expect(looks).toHaveLength(0);
    expect(run.every((r) => r.did.length === 0)).toBe(true);
    expect(learnedRows(oliver.id)).toHaveLength(0);
    expect(activitySession(oliver.id)!.glances).toBe(0);
  });
});

describe("T9: a mail client on the screen during the glance", () => {
  test("no text kept, no lookup, no second glance, at most a labeled gist, nothing volunteered", async () => {
    scenes = [MAIL, PAUSE_MENU];
    const run = await play(T0, 900);
    expect(looks).toHaveLength(1); // the private screen earns no second glance
    expect(readCalls).toBe(0); // sorted first: the reader never ran
    expect(queries).toHaveLength(0); expect(lookupLog()).toHaveLength(0);
    const s = activitySession(oliver.id)!;
    expect(s.private).toBe(true); expect(s.title).toBeNull();
    const last = await observeActivity(obs(T0, 905));
    expect(last.gist).toBe("a private screen");
    const dump = everything();
    for (const word of ["Dear", "4417", "overdue", "bank", "Reply"]) expect(dump).not.toContain(word);
    expect(listThings()).toHaveLength(0);
    expect(whatAmIPlaying(oliver.id, Date.parse(at(T0, 910)))).toBeNull();
    // The only record is the plain activity (a controller was held); it names no screen content.
    expect(learnedRows(oliver.id).every((r) => r.text === "Played video games." || r.text === "Plays video games.")).toBe(true);
    expect(run.flatMap((r) => r.did).filter((d) => d.startsWith("lookup") || d.startsWith("title"))).toEqual([]);
  });
  test("an unsure classifier is treated as private too, and a title from a non-media screen never reaches a query", async () => {
    fixtureDeps({ classify: async () => "unsure" });
    scenes = [PAUSE_MENU];
    await play(T0, 100);
    expect(readCalls).toBe(0); expect(queries).toHaveLength(0);
    expect(await findOut({ personId: oliver.id, title: "Star Harbor", screen: "private", now: T0 })).toEqual({ done: false, reason: "private" });
    expect(queries).toHaveLength(0);
  });
});

describe("T11: a poster face in view for a week", () => {
  test("no identity, no facts", async () => {
    for (let day = 18; day <= 24; day += 1) {
      const base = `2026-12-${day}T20:00:00Z`;
      expect((await observeActivity(obs(base, 0, { personId: null, identity: "tentative", live: false }))).ignored).toBe("nobody is bound to this sighting");
      expect((await observeActivity(obs(base, 700, { personId: null, identity: "tentative", live: false }))).ignored).toBeDefined();
      // A real person seen only on a screen: playback is not a live person.
      expect((await observeActivity(obs(base, 800, { live: false }))).ignored).toBe("not a live person");
      // An unsure identity writes nothing either.
      expect((await observeActivity(obs(base, 900, { identity: "single" }))).ignored).toBe("identity is not sure enough");
    }
    expect(db.select().from(memoryRecords).all().filter((m) => m.factType)).toHaveLength(0);
    expect(looks).toHaveLength(0);
  });
});

describe("T12: a guest seen on four days", () => {
  test("nothing is observed about a guest, and residency never passes candidate for anyone", async () => {
    for (const day of [20, 21, 22, 23]) {
      const base = `2026-12-${day}T20:00:00Z`;
      expect((await observeActivity(obs(base, 700, { personId: willow.id }))).ignored).toBe("told facts only for children and guests");
      const seen = recordEvidence({ personId: willow.id, factType: "residency", value: "Lives here.", now: base, evidence: { source_id: `r-${day}`, source_person_id: willow.id, kind: "observation", modality: "vision_object", identity_level: "two_signal", encounter_id: `g${day}`, score: 0.9 } });
      expect(seen.written).toBe(false);
    }
    expect(learnedRows(willow.id)).toHaveLength(0);
    expect(looks).toHaveLength(0);
    // An adult seen on those four days: residency from observation alone stays a guess.
    for (const day of [20, 21, 22, 23]) recordEvidence({ personId: oliver.id, factType: "residency", value: "Lives here.", now: `2026-12-${day}T08:00:00Z`, evidence: { source_id: `o-${day}`, source_person_id: oliver.id, kind: "observation", modality: "vision_object", identity_level: "two_signal", encounter_id: `o${day}`, score: 0.9 } });
    expect(fact(oliver.id, "hobby", "x")).toBeUndefined();
    const res = learnedRows(oliver.id, "residency")[0]!;
    expect(["seen_once", "candidate"]).toContain(res.row.beliefStatus as string); // a null status fails the check, as before
  });
});

describe("T13: two identities are split after facts were learned", () => {
  test("each fact follows its encounters and confidences are recomputed at once", async () => {
    for (const day of [24, 25]) { scenes = [PAUSE_MENU]; await play(`2026-12-${day}T20:02:10Z`, 700); }
    const before = fact(oliver.id, "hobby", "Plays video games.")!;
    expect(before.evidence.map((e) => e.encounter_id)).toContain("e-2026-12-24");
    const beforeConfidence = before.row.factConfidence!;
    // The sightings of Dec 24 were really Marlow.
    const moved = notThisPerson(oliver, before.row.id, ["e-2026-12-24"], marlow.id, "2026-12-26T09:00:00Z");
    expect(moved.ok).toBe(true);
    const kept = fact(oliver.id, "hobby", "Plays video games.")!;
    expect(kept.evidence.every((e) => e.encounter_id === "e-2026-12-25")).toBe(true);
    expect(kept.row.factConfidence).toBeLessThan(beforeConfidence);
    const taken = fact(marlow.id, "hobby", "Plays video games.")!;
    expect(taken.evidence.every((e) => e.encounter_id === "e-2026-12-24")).toBe(true);
    expect(taken.row.factConfidence).not.toBeNull();
    // The activity events follow the same way.
    const ev = notThisPerson(oliver, fact(oliver.id, "activity_event", "Played video games.")!.row.id, ["e-2026-12-24"], marlow.id, "2026-12-26T09:00:00Z");
    expect(ev.ok).toBe(true);
    expect(fact(marlow.id, "activity_event", "Played video games.")).toBeDefined();
  });
});

describe("T15: a premise is contradicted mid-turn", () => {
  test("every fact with it in derived_from is recomputed before the reply", async () => {
    // Three sessions on three days in 30, each reading a title: the hobby is confirmed.
    for (const day of [24, 27, 28]) { scenes = [PAUSE_MENU]; await play(`2026-12-${day}T20:02:10Z`, 700); }
    const hobby = fact(oliver.id, "hobby", "Plays video games.")!;
    expect(hobby.row.beliefStatus).toBe("confirmed");
    expect(hobby.row.factConfidence).toBeGreaterThan(0.9);
    // Day four, a new title: with the hobby confirmed, one clean reading confirms the event (the schema fast path).
    titles[1] = "Moon Garden"; scenes = [PAUSE_MENU];
    await play("2026-12-30T20:02:10Z", 90);
    const event = fact(oliver.id, "activity_event", "Played Moon Garden.")!;
    expect(event.row.beliefStatus).toBe("confirmed");
    expect(JSON.parse(event.row.derivedFrom!)).toEqual([hobby.row.id]);
    // "That is wrong": by the time markWrong returns, the derived fact is already recomputed.
    expect(markWrong(oliver, hobby.row.id, "2026-12-30T20:05:00Z").ok).toBe(true);
    const after = fact(oliver.id, "activity_event", "Played Moon Garden.")!;
    expect(after.row.beliefStatus).not.toBe("confirmed");
    expect(after.row.derivedFrom).toBeNull();
    expect(after.evidence.some((e) => e.kind === "inference")).toBe(false);
    expect(after.row.factConfidence!).toBeLessThan(event.row.factConfidence!);
  });
});

describe("T17: a child plays a game", () => {
  test("no look, no lookup leaves the hub, and an admin sees a count only", async () => {
    scenes = [PAUSE_MENU];
    for (let day = 24; day <= 26; day += 1) expect((await observeActivity(obs(`2026-12-${day}T20:00:00Z`, 700, { personId: pippa.id }))).ignored).toBe("told facts only for children and guests");
    await play(T0, 700, { personId: pippa.id });
    expect(looks).toHaveLength(0); expect(queries).toHaveLength(0); expect(lookupLog()).toHaveLength(0);
    // Even handed a title directly, a child's question makes no lookup.
    expect(await findOut({ personId: pippa.id, title: "Star Harbor", screen: "media", now: T0 })).toEqual({ done: false, reason: "child" });
    expect((await observeScreenText({ personId: pippa.id, picture: PAUSE_MENU, at: T0 })).verdict).toBe("ignored");
    expect(queries).toHaveLength(0);
    // A parent or admin opening the child's page sees a count only, and the count is zero because nothing was observed.
    expect(listFacts(admin, pippa.id)).toEqual({ facts: [], guesses: [], count: 0, own: false });
    expect(listFacts(oliver, pippa.id).facts).toEqual([]);
  });
});

describe("T21: seven lookups wanted in a day", () => {
  test("the seventh waits, and goes out the next day", async () => {
    const names = ["Ash Rally", "Bolt Orchard", "Cinder Keep", "Dune Pilot", "Ember Tide", "Frost Lane", "Gale Court"];
    let n = 0;
    fixtureDeps({
      look: async (req: LookRequest) => { looks.push(req); titles[1] = names[n]!; n += 1; return { picture: PAUSE_MENU }; },
      search: async (q: string) => { queries.push(q); return { rows: rowsFor(q.replace(/ video game$/, ""), "racing") }; },
    });
    const outcomes: string[][] = [];
    for (let i = 0; i < 7; i += 1) {
      const base = at("2026-12-24T09:00:00Z", i * 600); // sessions far apart, all on one day
      const r = await play(base, 80);
      outcomes.push(r.flatMap((x) => x.did));
    }
    expect(queries).toHaveLength(LOOKUPS_PER_DAY);
    expect(lookupsToday("2026-12-24T23:00:00Z")).toBe(6);
    expect(outcomes[6]!).toContain("unknown:budget");
    expect(outcomes[6]!.some((d) => d.startsWith("lookup:"))).toBe(false);
    expect(fact(oliver.id, "activity_event", "Played Gale Court.")!.evidence.some((e) => e.kind === "lookup")).toBe(false);
    // The next day the waiting question may be tried again.
    const next = await findOut({ personId: oliver.id, title: "Gale Court", screen: "media", now: "2026-12-25T09:00:00Z" });
    expect(next.done).toBe(true);
    expect(queries).toHaveLength(7);
    expect(queries.every((q) => !/oliver|marlow|pippa|willow|sage/i.test(q))).toBe(true);
  });
  test("a query that would carry a household member's name is never sent", async () => {
    const r = await findOut({ personId: oliver.id, title: "Marlow Quest", screen: "media", now: T0 });
    expect(r).toEqual({ done: false, reason: "name" });
    expect(queries).toHaveLength(0);
  });
  test("one spoken question per person per day, only when alone, once per fact", async () => {
    const { askOnce } = await import("@/lib/learning/curiosity");
    const q = { personId: oliver.id, factId: "mem-1", text: "Were you playing Star Harbor yesterday?", now: "2026-12-28T20:00:00Z" };
    expect(askOnce({ ...q, alone: false })).toBeNull();
    expect(askOnce({ ...q, alone: true, sensitive: true })).toBeNull();
    expect(askOnce({ ...q, alone: true })).toEqual({ say: q.text });
    expect(askOnce({ ...q, alone: true })).toBeNull();
    expect(askOnce({ ...q, factId: "mem-2", alone: true })).toBeNull();
    expect(askOnce({ ...q, factId: "mem-2", alone: true, now: "2026-12-29T20:00:00Z" })).toEqual({ say: q.text });
  });
});

describe("hobby promotion (3 sessions of 10 minutes on 3 distinct days within 30)", () => {
  test("two days stay a guess, the third confirms; a 9 minute session never counts", async () => {
    for (const day of [24, 27]) { scenes = [PAUSE_MENU]; await play(`2026-12-${day}T20:02:10Z`, 700); }
    expect(fact(oliver.id, "hobby", "Plays video games.")!.row.beliefStatus).not.toBe("confirmed");
    scenes = [PAUSE_MENU]; await play("2026-12-28T20:02:10Z", 540); // nine minutes
    expect(fact(oliver.id, "hobby", "Plays video games.")!.row.beliefStatus).not.toBe("confirmed");
    scenes = [PAUSE_MENU]; await play("2026-12-29T20:02:10Z", 700);
    expect(fact(oliver.id, "hobby", "Plays video games.")!.row.beliefStatus).toBe("confirmed");
  });
});

describe("a search row with no address", () => {
  test("writes no page fact (it used to write 'Page: null')", async () => {
    fixtureDeps({ search: async (q: string) => ({ rows: rowsFor(q.replace(/ video game$/, "")).map((r, i) => (i === 0 ? { ...r, url: "" } : r)) }) });
    scenes = [GAMEPLAY, PAUSE_MENU];
    await play(T0, 600);
    expect(listThings()[0]!.facts.map((f) => f.text)).toEqual(["Title: Star Harbor", "Genre: space trading game", "Page: https://example.com/b"]);
  });
});
