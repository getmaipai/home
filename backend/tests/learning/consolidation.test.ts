// CL-CONSOLIDATION-01 (phase 6): background consolidation maintains, never decides. Every test drives the real path:
// hearLine writes the evidence, runConsolidation maintains, the assertion reads the stored row or the queue.
import { beforeEach, describe, expect, test } from "bun:test";
import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { memoryRecords, openQuestions, people } from "@/db/schema";
import { TestClient } from "../client";
import { resetDb } from "../reset-db";
import { __resetSettingsCacheForTests, setHouseholdSettingValue } from "@/lib/settings";
import { hearLine, resetWorkingMemory, type HeardLine } from "@/lib/learning/fastLoop";
import { learnedRows, recordEvidence } from "@/lib/learning/evidenceWriter";
import { consolidationOn, markBusy, runConsolidation } from "@/lib/learning/consolidation";
import { markWrong, notThisPerson } from "@/lib/learning/toldFacts";
import type { PersonRow } from "@/types";

let lucia: PersonRow;
let oliver: PersonRow;
const pt = (at: string, enc: string, x: Partial<HeardLine> = {}): HeardLine => ({ personId: lucia.id, text: "Bom dia, tudo bem com voce hoje", language: "pt", languageScore: 0.93, seconds: 4, live: true, identity: "two_signal", encounterId: enc, turnId: `t-${at}-${Math.random()}`, now: at, ...x });
const lang = () => learnedRows(lucia.id, "language")[0]!;

/** Lucia: candidate on day 1, confirmed on day 3, through the real fast loop. */
function confirmLanguage() {
  hearLine(pt("2026-12-24T19:10:05Z", "e1"));
  for (const s of ["10:30", "10:50", "11:10", "11:30", "11:50"]) hearLine(pt(`2026-12-24T19:${s}Z`, "e1", { seconds: 7, repliedIn: "pt" }));
  // Consolidation, when on, has looked for the opposite once the encounter ended; the online rule then confirms on day 3.
  runConsolidation({ trigger: "encounter_end", personId: lucia.id, now: "2026-12-24T19:30:00Z" });
  hearLine(pt("2026-12-26T08:30:02Z", "e3", { seconds: 12 }));
  hearLine(pt("2026-12-26T08:31:00Z", "e3", { seconds: 10 }));
}
const setFlag = (key: string, on: boolean) => { expect(setHouseholdSettingValue(key, on).ok).toBe(true); __resetSettingsCacheForTests(); };

beforeEach(async () => {
  resetDb(); resetWorkingMemory();
  const client = new TestClient();
  expect((await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" })).status).toBe(201);
  await client.post("/api/people", { displayName: "Lucia", role: "adult", secret: "adultpin1" });
  await client.post("/api/people", { displayName: "Oliver", role: "adult", secret: "adultpin2" });
  lucia = db.select().from(people).where(eq(people.displayName, "Lucia")).get()! as PersonRow;
  oliver = db.select().from(people).where(eq(people.displayName, "Oliver")).get()! as PersonRow;
  setFlag("learning.enabled", true);
});

describe("flags", () => {
  test("consolidation is off by default and a run does nothing while off", () => {
    confirmLanguage();
    expect(consolidationOn()).toBe(false);
    const r = runConsolidation({ trigger: "daily", now: "2030-01-01T00:00:00Z" });
    expect(r.ran).toBe(false);
    expect(lang().row.beliefStatus).toBe("confirmed");
  });
});

describe("T16: decay, demotion and expiry", () => {
  beforeEach(() => setFlag("learning.consolidation.enabled", true));
  test("two half-lives with no new evidence: confirmed returns to candidate and joins the still-true queue", () => {
    confirmLanguage();
    expect(lang().row.beliefStatus).toBe("confirmed");
    const r = runConsolidation({ trigger: "daily", now: "2027-12-21T00:00:00Z" });
    expect(r.demoted).toBe(1);
    expect(lang().row.beliefStatus).toBe("candidate");
    expect(lang().row.factConfidence!).toBeLessThan(0.7);
    expect(lang().row.factConfidence!).toBeGreaterThanOrEqual(0.3);
    const q = db.select().from(openQuestions).where(eq(openQuestions.source, "learning:still_true")).all();
    expect(q).toHaveLength(1);
    expect(q[0]!.kind).toBe("clarify_fact");
    expect(q[0]!.status).toBe("pending");
    expect(q[0]!.person).toBe(lucia.id);
    expect(q[0]!.subjectId).toBe(lang().row.id);
    // Running again never queues a second question for the same fact.
    runConsolidation({ trigger: "daily", now: "2027-12-22T00:00:00Z" });
    expect(db.select().from(openQuestions).where(eq(openQuestions.source, "learning:still_true")).all()).toHaveLength(1);
  });
  test("four half-lives: expired, valid_to set, the text in the past tense, the queued question closed", () => {
    confirmLanguage();
    runConsolidation({ trigger: "daily", now: "2027-12-21T00:00:00Z" });
    const r = runConsolidation({ trigger: "daily", now: "2028-12-15T00:00:00Z" });
    expect(r.expired).toBe(1);
    const row = lang().row;
    expect(row.beliefStatus).toBe("expired");
    expect(row.validTo).toBe("2028-12-15T00:00:00Z");
    expect(lang().text).toBe("Spoke Portuguese.");
    expect(row.status).toBe("archived");
    expect(db.select().from(openQuestions).where(eq(openQuestions.source, "learning:still_true")).get()!.status).toBe("expired");
  });
  test("use alone never refreshes a fact: markSaid does not stop the decay", async () => {
    confirmLanguage();
    const { markSaid } = await import("@/lib/learning/toldFacts");
    for (let i = 0; i < 5; i++) markSaid(lang().row.id, "2027-12-20T00:00:00Z");
    runConsolidation({ trigger: "daily", now: "2027-12-21T00:00:00Z" });
    expect(lang().row.beliefStatus).toBe("candidate");
  });
});

describe("expiry of guesses", () => {
  beforeEach(() => setFlag("learning.consolidation.enabled", true));
  test("a seen_once guess with no second group is deleted after 30 days, and not before", () => {
    hearLine(pt("2026-12-24T19:10:05Z", "e1"));
    runConsolidation({ trigger: "daily", now: "2027-01-20T00:00:00Z" });
    expect(learnedRows(lucia.id, "language")).toHaveLength(1);
    const r = runConsolidation({ trigger: "daily", now: "2027-01-25T00:00:00Z" });
    expect(r.deleted).toBe(1);
    expect(learnedRows(lucia.id, "language")).toHaveLength(0);
    const raw = db.select().from(memoryRecords).where(eq(memoryRecords.person, lucia.id)).all().filter((m) => m.factType);
    expect(raw[0]!.deletedAt).toBeTruthy();
    expect(raw[0]!.confidenceEvidence).toBe("[]");
    expect(raw[0]!.text).toBe("");
  });
  test("an unconfirmed candidate with no new group is deleted after 90 days", () => {
    hearLine(pt("2026-12-24T19:10:05Z", "e1"));
    for (const s of ["10:30", "10:50", "11:10"]) hearLine(pt(`2026-12-24T19:${s}Z`, "e1", { seconds: 7, repliedIn: "pt" }));
    expect(lang().row.beliefStatus).toBe("candidate");
    runConsolidation({ trigger: "daily", now: "2027-02-01T00:00:00Z" });
    expect(learnedRows(lucia.id, "language")).toHaveLength(1);
    const r = runConsolidation({ trigger: "daily", now: "2027-04-01T00:00:00Z" });
    expect(r.deleted).toBe(1);
    expect(learnedRows(lucia.id, "language")).toHaveLength(0);
  });
});

describe("look for the opposite", () => {
  test("T2 and T3 still pass with consolidation on: the encounter-end pass releases the candidate for day 3", () => {
    setFlag("learning.consolidation.enabled", true);
    hearLine(pt("2026-12-24T19:10:05Z", "e1"));
    for (const s of ["10:30", "10:50", "11:10", "11:30", "11:50"]) hearLine(pt(`2026-12-24T19:${s}Z`, "e1", { seconds: 7, repliedIn: "pt" }));
    expect(lang().row.beliefStatus).toBe("candidate");
    expect(lang().row.factConfidence!).toBeCloseTo(0.82, 2);
    const r = runConsolidation({ trigger: "encounter_end", personId: lucia.id, now: "2026-12-24T19:20:00Z" });
    expect(r.exposed).toBe(1);
    hearLine(pt("2026-12-26T08:30:02Z", "e3", { seconds: 12 }));
    expect(lang().row.beliefStatus).toBe("candidate");
    hearLine(pt("2026-12-26T08:31:00Z", "e3", { seconds: 10 }));
    expect(lang().row.beliefStatus).toBe("confirmed");
    expect(lang().row.factConfidence!).toBeGreaterThan(0.95);
  });
  test("a candidate never exposed to a possible contradiction is not promoted by the online rule; the pass releases it", () => {
    setFlag("learning.consolidation.enabled", true);
    hearLine(pt("2026-12-24T19:10:05Z", "e1"));
    for (const s of ["10:30", "10:50", "11:10"]) hearLine(pt(`2026-12-24T19:${s}Z`, "e1", { seconds: 7, repliedIn: "pt" }));
    hearLine(pt("2026-12-26T08:30:02Z", "e3", { seconds: 25 }));
    expect(lang().row.beliefStatus).toBe("candidate");
    expect(lang().row.factConfidence!).toBeGreaterThan(0.9);
    const r = runConsolidation({ trigger: "idle", now: "2026-12-26T08:40:00Z" });
    expect(r.exposed).toBe(1);
    expect(r.released).toBe(1);
    expect(lang().row.beliefStatus).toBe("confirmed");
  });
  test("a told fact confirms at once without waiting for the pass", () => {
    setFlag("learning.consolidation.enabled", true);
    const w = recordEvidence({ personId: lucia.id, factType: "name", value: "Called Lu.", now: "2026-12-24T10:00:00Z", evidence: { source_id: "t1", source_person_id: lucia.id, kind: "initial_assertion", modality: "speech_words", told: "self" } });
    expect(w.status).toBe("confirmed");
  });
  test("contrary evidence found: a one-cardinality candidate gets conflicts_with on both rows and is not released", () => {
    setFlag("learning.consolidation.enabled", true);
    for (const [v, id] of [["Lives in Lisbon.", "a"], ["Lives in Porto.", "b"]] as const) {
      for (const d of ["22", "23", "24"]) recordEvidence({ personId: lucia.id, factType: "residency", value: v, now: `2026-12-${d}T10:00:00Z`, evidence: { source_id: `${id}${d}`, source_person_id: lucia.id, kind: "observation", modality: "vision_activity", encounter_id: `${id}${d}`, identity_level: "two_signal", score: 0.9, duration_s: 900 } });
    }
    const r = runConsolidation({ trigger: "idle", now: "2026-12-26T00:00:00Z" });
    expect(r.conflicts).toBeGreaterThanOrEqual(2);
    const rows = learnedRows(lucia.id, "residency");
    for (const x of rows) expect(JSON.parse(x.row.conflictsWith).length).toBe(1);
  });
});

describe("replay", () => {
  test("20 older confirmed facts are re-scored per run, oldest check first, and drift is corrected", () => {
    setFlag("learning.consolidation.enabled", true);
    for (let i = 0; i < 25; i++) {
      recordEvidence({ personId: lucia.id, factType: "name", value: `Called Name${i}.`, now: "2026-12-24T10:00:00Z", evidence: { source_id: `t${i}`, source_person_id: lucia.id, kind: "initial_assertion", modality: "speech_words", told: "self" } });
    }
    const ids = learnedRows(lucia.id, "name").map((r) => r.row.id);
    for (const id of ids) db.update(memoryRecords).set({ factConfidence: 0.12 }).where(eq(memoryRecords.id, id)).run();
    const first = runConsolidation({ trigger: "daily", now: "2026-12-25T10:00:00Z" });
    expect(first.replayed).toBe(20);
    expect(first.drift).toBe(20);
    const fixed = learnedRows(lucia.id, "name").filter((r) => r.row.factConfidence! > 0.9).length;
    expect(fixed).toBe(20);
    const second = runConsolidation({ trigger: "daily", now: "2026-12-26T10:00:00Z" });
    expect(second.replayed).toBe(20);
    expect(second.drift).toBe(5);
    expect(learnedRows(lucia.id, "name").every((r) => r.row.factConfidence! > 0.9)).toBe(true);
  });
  test("an addressed turn interrupts a run between rows", () => {
    setFlag("learning.consolidation.enabled", true);
    for (let i = 0; i < 6; i++) recordEvidence({ personId: lucia.id, factType: "name", value: `Called N${i}.`, now: "2026-12-24T10:00:00Z", evidence: { source_id: `t${i}`, source_person_id: lucia.id, kind: "initial_assertion", modality: "speech_words", told: "self" } });
    let calls = 0;
    const r = runConsolidation({ trigger: "idle", now: "2026-12-25T10:00:00Z", yieldCheck: () => ++calls > 2 });
    expect(r.interrupted).toBe(true);
    markBusy(Date.parse("2026-12-25T10:00:00Z"));
  });
});

describe("T13: retraction cascades in the same pass", () => {
  test("a fact derived from a retracted one is recomputed without it, and a fact resting on nothing else is forgotten", () => {
    setFlag("learning.consolidation.enabled", true);
    setFlag("learning.kinds.enabled", true);
    // Parent: told, so confirmed. Child: one observation group plus an inference that rests on the parent.
    const parent = recordEvidence({ personId: oliver.id, factType: "hobby", value: "Plays video games.", now: "2026-12-24T20:00:00Z", evidence: { source_id: "p", source_person_id: oliver.id, kind: "initial_assertion", modality: "speech_words", told: "self" } });
    recordEvidence({ personId: oliver.id, factType: "taste", value: "Likes space games.", now: "2026-12-24T20:10:00Z", evidence: { source_id: "c1", source_person_id: oliver.id, kind: "observation", modality: "vision_activity", encounter_id: "e1", identity_level: "two_signal", score: 0.9, duration_s: 700 } });
    const child = recordEvidence({ personId: oliver.id, factType: "taste", value: "Likes space games.", now: "2026-12-24T20:11:00Z", evidence: { source_id: "c2", source_person_id: oliver.id, kind: "inference", modality: null, encounter_id: "e1", source_ref: parent.recordId! } });
    db.update(memoryRecords).set({ derivedFrom: JSON.stringify([parent.recordId]) }).where(eq(memoryRecords.id, child.recordId!)).run();
    const lone = recordEvidence({ personId: oliver.id, factType: "taste", value: "Likes chess.", now: "2026-12-24T20:12:00Z", evidence: { source_id: "l1", source_person_id: oliver.id, kind: "inference", modality: null, encounter_id: "e1", source_ref: parent.recordId! } });
    db.update(memoryRecords).set({ derivedFrom: JSON.stringify([parent.recordId]) }).where(eq(memoryRecords.id, lone.recordId!)).run();
    const before = learnedRows(oliver.id, "taste").find((r) => r.row.id === child.recordId)!.row.factConfidence!;
    expect(markWrong({ id: oliver.id, role: "adult" }, parent.recordId!, "2026-12-25T09:00:00Z").ok).toBe(true);
    const c = learnedRows(oliver.id, "taste").find((r) => r.row.id === child.recordId)!;
    expect(c.evidence.some((e) => e.kind === "inference")).toBe(false);
    expect(c.row.factConfidence!).toBeLessThan(before);
    expect(JSON.parse(c.row.derivedFrom ?? "[]")).toEqual([]);
    expect(learnedRows(oliver.id, "taste").find((r) => r.row.id === lone.recordId)).toBeUndefined();
  });
  test("a split moves each encounter's evidence with its identity and both facts are recomputed at once", () => {
    setFlag("learning.consolidation.enabled", true);
    hearLine(pt("2026-12-24T19:10:05Z", "e1"));
    hearLine(pt("2026-12-25T19:10:05Z", "e2", { seconds: 25 }));
    const f = lang();
    const moved = notThisPerson({ id: lucia.id, role: "adult" }, f.row.id, ["e2"], oliver.id, "2026-12-26T00:00:00Z");
    expect(moved.ok).toBe(true);
    const mine = lang();
    const his = learnedRows(oliver.id, "language")[0]!;
    expect(mine.evidence.every((e) => e.encounter_id === "e1")).toBe(true);
    expect(his.evidence.every((e) => e.identity_level === "tentative")).toBe(true);
    const before = [mine.row.factConfidence, his.row.factConfidence];
    runConsolidation({ trigger: "split", now: "2026-12-26T00:05:00Z" });
    expect([lang().row.factConfidence, learnedRows(oliver.id, "language")[0]!.row.factConfidence]).toEqual(before);
    expect(his.row.beliefStatus).toBe("seen_once");
  });
});

describe("T2 and T3 with the queue and runner on", () => {
  test("a pending still-true question is closed when the person forgets the fact", async () => {
    setFlag("learning.consolidation.enabled", true);
    confirmLanguage();
    runConsolidation({ trigger: "daily", now: "2027-12-21T00:00:00Z" });
    const { forgetFact } = await import("@/lib/learning/toldFacts");
    forgetFact({ id: lucia.id, role: "adult" }, lang().row.id, "2027-12-22T00:00:00Z");
    runConsolidation({ trigger: "daily", now: "2027-12-23T00:00:00Z" });
    const q = db.select().from(openQuestions).where(and(eq(openQuestions.source, "learning:still_true"), eq(openQuestions.person, lucia.id))).all();
    expect(q.every((x) => x.status === "expired")).toBe(true);
  });
});
