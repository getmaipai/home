// CL-KINDS-01 (phase 7): device_brand, taste and routine with their promotion rules, the sincerity rating for told statements (T8, T10),
// and the fitting harness over recorded household fixtures. Synthetic personas only.
import { beforeEach, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { people } from "@/db/schema";
import { TestClient } from "../client";
import { resetDb } from "../reset-db";
import { __resetSettingsCacheForTests, setHouseholdSettingValue } from "@/lib/settings";
import { learnedRows, recordEvidence } from "@/lib/learning/evidenceWriter";
import { recordToldStatement, rateSincerity } from "@/lib/learning/sincerity";
import { listFacts } from "@/lib/learning/toldFacts";
import { learningLine, resetWorkingMemory } from "@/lib/learning/fastLoop";
import { evaluate, maySayAloud, mayTellOthers } from "@/lib/learning/promotion";
import { weightFor } from "@/lib/learning/confidence";
import { fitHouseholds, loadHouseholdFixtures } from "@/lib/learning/fitting";
import type { Evidence } from "@/lib/learning/types";
import type { PersonRow } from "@/types";

let oliver: PersonRow;
const setFlag = (key: string, on: boolean) => { expect(setHouseholdSettingValue(key, on).ok).toBe(true); __resetSettingsCacheForTests(); };
const look = (id: string, at: string, x: Partial<Evidence> = {}): Omit<Evidence, "weight" | "observed_at"> & { at: string } => ({ at, source_id: id, source_person_id: oliver.id, kind: "observation", modality: "vision_object", encounter_id: `enc-${id}`, identity_level: "two_signal", score: 0.9, ...x }) as never;
const put = (type: "device_brand" | "taste" | "routine", value: string, e: ReturnType<typeof look>) => { const { at, ...evidence } = e; return recordEvidence({ personId: oliver.id, factType: type, value, now: at, evidence }); };

beforeEach(async () => {
  resetDb(); resetWorkingMemory();
  const client = new TestClient();
  expect((await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" })).status).toBe(201);
  await client.post("/api/people", { displayName: "Oliver", role: "adult", secret: "adultpin2" });
  oliver = db.select().from(people).where(eq(people.displayName, "Oliver")).get()! as PersonRow;
  setFlag("learning.enabled", true);
  setFlag("learning.kinds.enabled", true);
});

describe("flags", () => {
  test("the new fact types write nothing while learning.kinds.enabled is off", () => {
    setFlag("learning.kinds.enabled", false);
    const r = put("device_brand", "The TV is a Brandex.", look("a", "2026-12-24T20:00:00Z"));
    expect(r.written).toBe(false);
    expect(learnedRows(oliver.id)).toHaveLength(0);
  });
});

describe("device_brand", () => {
  test("two reads of the logo at 0.8 or more on separate looks confirm", () => {
    expect(put("device_brand", "The TV is a Brandex.", look("a", "2026-12-24T20:00:00Z")).status).toBe("seen_once");
    const r = put("device_brand", "The TV is a Brandex.", look("b", "2026-12-26T20:00:00Z"));
    expect(r.status).toBe("confirmed");
  });
  test("one read stays seen_once; a weak second read (0.7) does not confirm", () => {
    put("device_brand", "The TV is a Brandex.", look("a", "2026-12-24T20:00:00Z"));
    const r = put("device_brand", "The TV is a Brandex.", look("b", "2026-12-26T20:00:00Z", { score: 0.7 }));
    expect(r.status).not.toBe("confirmed");
  });
  test("one read plus a lookup that fits the model text confirms", () => {
    put("device_brand", "The TV is a Brandex.", look("a", "2026-12-24T20:00:00Z"));
    const r = put("device_brand", "The TV is a Brandex.", look("lk", "2026-12-24T20:01:00Z", { kind: "lookup", modality: "web_text", source_ref: "https://example.com/brandex-x1" }));
    expect(r.status).toBe("confirmed");
  });
  test("a logo shown inside a program or an ad never counts", () => {
    put("device_brand", "The TV is a Brandex.", look("a", "2026-12-24T20:00:00Z", { source_ref: "in_program:ad" }));
    const r = put("device_brand", "The TV is a Brandex.", look("b", "2026-12-26T20:00:00Z", { source_ref: "in_program:ad" }));
    expect(r.status).toBe("seen_once");
  });
});

describe("taste", () => {
  const cue = (id: string, at: string) => look(id, at, { source_ref: "cue:clothing" });
  test("clothing or a gift alone stays seen_once however often it is seen, and can only prompt a question", () => {
    let v = put("taste", "Likes Star Pup.", cue("a", "2026-12-01T10:00:00Z"));
    for (const d of ["05", "12", "20"]) v = put("taste", "Likes Star Pup.", cue(`c${d}`, `2026-12-${d}T10:00:00Z`));
    expect(v.status).toBe("seen_once");
    const f = learnedRows(oliver.id, "taste")[0]!;
    const verdict = evaluate({ fact_type: "taste", belief_status: "seen_once", blocked_until: null, evidence: f.evidence }, "2026-12-21T00:00:00Z");
    expect(verdict.prompt_question).toBe(true);
    expect(verdict.status).toBe("seen_once");
  });
  test("chosen or used on 3 occasions spread over 14 days or more confirms; over 9 days does not", () => {
    const use = (id: string, d: string) => put("taste", "Likes Star Pup.", look(id, `2026-12-${d}T10:00:00Z`, { modality: "vision_activity", duration_s: 300 }));
    use("u1", "01"); use("u2", "05");
    expect(use("u3", "10").status).not.toBe("confirmed");
    expect(use("u4", "16").status).toBe("confirmed");
  });
  test("told on two distinct days confirms", async () => {
    await recordToldStatement({ personId: oliver.id, factType: "taste", value: "Likes oat milk.", text: "I like oat milk in my coffee", turnId: "t1", encounterId: "e1", told: "self", now: "2026-12-24T09:00:00Z" });
    const r = await recordToldStatement({ personId: oliver.id, factType: "taste", value: "Likes oat milk.", text: "oat milk is my favorite", turnId: "t2", encounterId: "e2", told: "self", now: "2026-12-26T09:00:00Z" });
    expect(r.status).toBe("confirmed");
  });
  test("told once and seen once confirms", async () => {
    await recordToldStatement({ personId: oliver.id, factType: "taste", value: "Likes oat milk.", text: "I like oat milk in my coffee", turnId: "t1", encounterId: "e1", told: "self", now: "2026-12-24T09:00:00Z" });
    const r = put("taste", "Likes oat milk.", look("s", "2026-12-25T09:00:00Z", { modality: "vision_activity", duration_s: 120 }));
    expect(r.status).toBe("confirmed");
  });
});

describe("routine", () => {
  const day = (n: number) => `2026-12-${String(n).padStart(2, "0")}T07:30:00Z`;
  const rec = (n: number) => put("routine", "Makes coffee around 7:30.", look(`r${n}`, day(n), { modality: "vision_activity", duration_s: 300 }));
  test("the same pattern on 5 of 14 days confirms; on 4 does not", () => {
    for (const n of [1, 3, 5, 8]) rec(n);
    expect(learnedRows(oliver.id, "routine")[0]!.row.beliefStatus).not.toBe("confirmed");
    expect(rec(12).status).toBe("confirmed");
  });
  test("5 days spread over a month is not a routine", () => {
    for (const n of [1, 8, 15, 22]) rec(n);
    expect(rec(29).status).not.toBe("confirmed");
  });
  test("a routine is never said to anyone else", () => {
    expect(mayTellOthers("routine", "confirmed")).toBe(false);
    expect(mayTellOthers("language", "confirmed")).toBe(true);
    expect(maySayAloud("confirmed")).toBe(true);
    expect(maySayAloud("candidate")).toBe(false);
    expect(maySayAloud("seen_once")).toBe(false);
  });
});

describe("T8 and T10: sincerity", () => {
  test("T8: laughter, a sarcastic phrase, or a conflict with a confirmed fact each mark a statement doubtful", () => {
    expect(rateSincerity({ text: "I love broccoli", laughter: true }).doubtful).toBe(true);
    expect(rateSincerity({ text: "Oh yeah, right, I totally love broccoli" }).doubtful).toBe(true);
    expect(rateSincerity({ text: "I love broccoli", conflictsWithConfirmed: true }).doubtful).toBe(true);
    expect(rateSincerity({ text: "I like oat milk in my coffee" }).doubtful).toBe(false);
  });
  test("T8: the model may only raise doubt, never clear it, and a garbage proposal is ignored", () => {
    expect(rateSincerity({ text: "I love broccoli", laughter: true, proposal: { sincere: 0.99 } }).doubtful).toBe(true);
    expect(rateSincerity({ text: "I like oat milk", proposal: { sincere: 0.2 } }).doubtful).toBe(true);
    expect(rateSincerity({ text: "I like oat milk", proposal: { sincere: Number.NaN } }).doubtful).toBe(false);
    expect(rateSincerity({ text: "I like oat milk", proposal: { sincere: 7 } }).doubtful).toBe(false);
  });
  test("T10: 'I love broccoli' said with laughter, once: seen_once at +1.0, never spoken, shown only as a guess", async () => {
    const r = await recordToldStatement({ personId: oliver.id, factType: "taste", value: "Likes broccoli.", text: "I love broccoli", laughter: true, turnId: "t1", encounterId: "e1", told: "self", now: "2026-12-24T19:00:00Z" });
    expect(r.status).toBe("seen_once");
    const row = learnedRows(oliver.id, "taste")[0]!;
    expect(row.evidence[0]!.doubtful).toBe(true);
    expect(row.evidence[0]!.weight).toBe(1.0);
    expect(weightFor({ kind: "initial_assertion", told: "self", doubtful: false })).toBe(4.0);
    const view = listFacts({ id: oliver.id, role: "adult" }, oliver.id);
    expect(view.facts).toHaveLength(0);
    expect(view.guesses).toHaveLength(1);
    expect(learningLine(oliver.id, Date.parse("2026-12-24T19:00:01Z"))).toBe("");
    expect(maySayAloud(row.row.beliefStatus as never)).toBe(false);
  });
  test("T10: a sincere told taste enters at +4.0, and the doubtful one is confirmed only by matching behavior or a second day", async () => {
    await recordToldStatement({ personId: oliver.id, factType: "taste", value: "Likes broccoli.", text: "I love broccoli", laughter: true, turnId: "t1", encounterId: "e1", told: "self", now: "2026-12-24T19:00:00Z" });
    const second = await recordToldStatement({ personId: oliver.id, factType: "taste", value: "Likes broccoli.", text: "I really do like broccoli, honest", turnId: "t2", encounterId: "e2", told: "self", now: "2026-12-26T19:00:00Z" });
    expect(second.status).not.toBe("confirmed");
    const behavior = put("taste", "Likes broccoli.", look("eat1", "2026-12-27T19:00:00Z", { modality: "vision_activity", duration_s: 200 }));
    expect(behavior.status).toBe("confirmed");
  });
  test("the model proposes, code decides: a throwing proposer falls back to the code rating", async () => {
    const r = await recordToldStatement({ personId: oliver.id, factType: "taste", value: "Likes oat milk.", text: "I like oat milk in my coffee", turnId: "t9", encounterId: "e1", told: "self", now: "2026-12-24T09:00:00Z", propose: async () => { throw new Error("model down"); } });
    expect(r.written).toBe(true);
    expect(learnedRows(oliver.id, "taste")[0]!.evidence[0]!.doubtful).toBeFalsy();
  });
});

describe("hobby floor (owner decision 2026-12-26)", () => {
  test("three observed sessions leave a hobby at candidate; the person's own word confirms it", () => {
    for (const [i, d] of ["20", "22", "24"].entries()) {
      const r = recordEvidence({ personId: oliver.id, factType: "hobby", value: "Plays the guitar.", now: `2026-12-${d}T19:00:00Z`, evidence: { source_id: `g${i}`, source_person_id: oliver.id, kind: "observation", modality: "vision_object", encounter_id: `enc-g${i}`, identity_level: "two_signal", score: 0.9, seconds: 900 } as never });
      expect(r.written).toBe(true);
    }
    const row = learnedRows(oliver.id, "hobby")[0]!;
    const v = evaluate({ fact_type: "hobby", belief_status: null, blocked_until: null, evidence: row.evidence }, "2026-12-24T20:00:00Z");
    expect(v.status).toBe("candidate");
    expect(v.confidence).toBeGreaterThan(0.8);
    expect(v.confidence).toBeLessThan(0.9);
  });
});

describe("fitting harness", () => {
  test("replays recorded household fixtures through the real rules and reports false-positive and miss rates per fact type", () => {
    const fixtures = loadHouseholdFixtures();
    expect(fixtures.length).toBeGreaterThanOrEqual(4);
    const report = fitHouseholds(fixtures);
    for (const t of ["language", "device_brand", "taste", "routine", "hobby"] as const) {
      expect(report.byType[t]).toBeDefined();
      expect(report.byType[t]!.cases).toBeGreaterThan(0);
      expect(report.byType[t]!.falsePositiveRate).toBeGreaterThanOrEqual(0);
      expect(report.byType[t]!.missRate).toBeGreaterThanOrEqual(0);
    }
    // The traps in the fixtures (clothing only, a logo in an ad, a joke, a visitor) must not confirm.
    expect(report.byType.taste!.falsePositiveRate).toBe(0);
    expect(report.byType.device_brand!.falsePositiveRate).toBe(0);
    expect(report.byType.routine!.falsePositiveRate).toBe(0);
    expect(report.markdown).toContain("false positive");
    expect(report.fittedOnRealData).toBe(false);
  });
  test("the fixtures name only roster personas and no real data", () => {
    const text = JSON.stringify(loadHouseholdFixtures());
    expect(text).not.toMatch(/@|192\.168|jesse|torres/i);
  });
});
