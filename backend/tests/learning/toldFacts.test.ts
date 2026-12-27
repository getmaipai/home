// CL-TOLD-01 (T14, T18, T19, T20): a person sees and corrects their own learned facts; nobody else reads them; saying a fact is not evidence.
import { beforeEach, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { memoryRecords, people } from "@/db/schema";
import { TestClient } from "../client";
import { resetDb } from "../reset-db";
import { __resetSettingsCacheForTests, setHouseholdSettingValue } from "@/lib/settings";
import { hearLine, learningLine, resetWorkingMemory } from "@/lib/learning/fastLoop";
import { learnedRows, recordEvidence } from "@/lib/learning/evidenceWriter";
import { editFact, forgetFact, forgetMe, listFacts, markRight, markSaid, markWrong, notThisPerson, whatDoYouKnow } from "@/lib/learning/toldFacts";
import type { PersonRow } from "@/types";

let client: TestClient; let oliver: PersonRow; let lucia: PersonRow; let sage: PersonRow;
const T = "2026-12-24T20:00:00Z";
const session = (day: string, enc: string) => [0, 1].map((k) => recordEvidence({ personId: oliver.id, factType: "hobby", value: "Plays video games.", now: `2026-${day}T20:${k}2:00Z`, evidence: { source_id: `${enc}-${k}`, source_person_id: null, kind: "observation", modality: "vision_activity", encounter_id: enc, identity_level: "two_signal", score: 0.9, duration_s: 360 } }));
const adult = async (n: string) => { await client.post("/api/people", { displayName: n, role: "adult", secret: "adultpin1" }); return db.select().from(people).where(eq(people.displayName, n)).get()! as PersonRow; };

beforeEach(async () => {
  resetDb(); resetWorkingMemory(); client = new TestClient();
  expect((await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" })).status).toBe(201);
  sage = db.select().from(people).where(eq(people.displayName, "Sage")).get()! as PersonRow;
  oliver = await adult("Oliver"); lucia = await adult("Lucia");
  setHouseholdSettingValue("learning.enabled", true); __resetSettingsCacheForTests();
});

describe("T14: that is wrong", () => {
  test("a confirmed hobby marked wrong stays contradicted through 3 more sessions inside 180 days; the person can say it again", () => {
    for (const [d, e] of [["12-24", "e1"], ["12-27", "e2"], ["12-30", "e3"]] as const) session(d, e);
    const hobby = learnedRows(oliver.id, "hobby")[0]!;
    expect(hobby.row.beliefStatus).toBe("confirmed");
    const w = markWrong(oliver, hobby.row.id, "2027-01-02T10:00:00Z");
    expect(w.ok && Math.round((Date.parse(w.value.blocked_until) - Date.parse("2027-01-02T10:00:00Z")) / 86_400_000)).toBe(180);
    for (const [d, e] of [["01-05", "e4"], ["01-08", "e5"], ["01-11", "e6"]] as const) for (const r of session(d.replace("01", "01"), e)) void r;
    const after = db.select().from(memoryRecords).where(eq(memoryRecords.id, hobby.row.id)).get()!;
    expect(after.beliefStatus).toBe("contradicted");
    expect(learnedRows(oliver.id, "hobby").filter((r) => r.row.beliefStatus !== "contradicted")).toHaveLength(0);
    const said = recordEvidence({ personId: oliver.id, factType: "hobby", value: "Plays video games.", now: "2027-02-01T10:00:00Z", evidence: { source_id: "told-1", source_person_id: oliver.id, kind: "initial_assertion", modality: "speech_words", told: "self" } });
    expect(said.written).toBe(true);
    expect(said.status).toBe("confirmed");
  });
});

describe("T18: what do you know about me", () => {
  test("with another person present: a count and an offer only", () => {
    recordEvidence({ personId: oliver.id, factType: "hobby", value: "Plays video games.", now: T, evidence: { source_id: "t", source_person_id: oliver.id, kind: "initial_assertion", told: "self" } });
    const crowd = whatDoYouKnow(oliver, { alone: false }).say;
    expect(crowd).toContain("1 things");
    expect(crowd).not.toContain("video games");
    const alone = whatDoYouKnow(oliver, { alone: true }).say;
    expect(alone).toContain("You told me: Plays video games.");
  });
  test("guesses are offered apart and never read out", () => {
    hearLine({ personId: oliver.id, text: "Bom dia a todos", language: "pt", languageScore: 0.9, seconds: 4, live: true, identity: "two_signal", encounterId: "e1", turnId: "t1", now: T });
    const alone = whatDoYouKnow(oliver, { alone: true }).say;
    expect(alone).toContain("one guess");
    expect(alone).not.toContain("Portuguese");
  });
  test("an admin or another adult sees a count, never the facts", () => {
    recordEvidence({ personId: oliver.id, factType: "hobby", value: "Plays video games.", now: T, evidence: { source_id: "t", source_person_id: oliver.id, kind: "initial_assertion", told: "self" } });
    for (const viewer of [sage, lucia]) expect(listFacts(viewer, oliver.id)).toEqual({ facts: [], guesses: [], count: 1, own: false });
    expect(listFacts(oliver, oliver.id).facts[0]!.text).toBe("Plays video games.");
  });
});

describe("T19: forget me", () => {
  test("facts, evidence and working beliefs are gone, and a restored copy does not bring them back", () => {
    hearLine({ personId: oliver.id, text: "My name is Marlow", seconds: 2, live: true, identity: "single", encounterId: "e1", turnId: "t1", now: T });
    recordEvidence({ personId: oliver.id, factType: "hobby", value: "Plays video games.", now: T, evidence: { source_id: "t", source_person_id: oliver.id, kind: "initial_assertion", told: "self" } });
    expect(learningLine(oliver.id, Date.parse(T))).toContain("Marlow");
    expect(forgetMe(oliver.id, T)).toEqual({ forgotten: 2 });
    expect(learnedRows(oliver.id)).toHaveLength(0);
    expect(learningLine(oliver.id, Date.parse(T))).toBe("");
    const rows = db.select().from(memoryRecords).where(eq(memoryRecords.person, oliver.id)).all().filter((r) => r.factType);
    for (const r of rows) { expect(r.text).toBe(""); expect(r.confidenceEvidence).toBe("[]"); expect(r.deletedAt).not.toBeNull(); }
  });
  test("an admin may delete one fact, never read it; a stranger gets 404", () => {
    const r = recordEvidence({ personId: oliver.id, factType: "hobby", value: "Plays video games.", now: T, evidence: { source_id: "t", source_person_id: oliver.id, kind: "initial_assertion", told: "self" } });
    expect(markWrong(lucia, r.recordId!, T).ok).toBe(false);
    expect(forgetFact(lucia, r.recordId!, T).ok).toBe(false);
    expect(forgetFact(sage, r.recordId!, T).ok).toBe(true);
  });
});

describe("T20: saying a fact aloud", () => {
  test("five times leaves the evidence and the confidence unchanged", () => {
    const r = recordEvidence({ personId: oliver.id, factType: "hobby", value: "Plays video games.", now: T, evidence: { source_id: "t", source_person_id: oliver.id, kind: "initial_assertion", told: "self" } });
    const before = db.select().from(memoryRecords).where(eq(memoryRecords.id, r.recordId!)).get()!;
    for (let i = 0; i < 5; i++) markSaid(r.recordId!, T);
    const after = db.select().from(memoryRecords).where(eq(memoryRecords.id, r.recordId!)).get()!;
    expect(after.confidenceEvidence).toBe(before.confidenceEvidence);
    expect(after.factConfidence).toBe(before.factConfidence);
    expect(after.uses).toBe(before.uses + 5);
  });
});

describe("Right and Not this person", () => {
  test("Right adds the person's own word: a guess becomes confirmed", () => {
    const r = recordEvidence({ personId: oliver.id, factType: "hobby", value: "Plays video games.", now: T, evidence: { source_id: "o", source_person_id: null, kind: "observation", modality: "vision_activity", encounter_id: "e1", identity_level: "two_signal", score: 0.9, duration_s: 700 } });
    const v = markRight(oliver, r.recordId!, "2026-12-25T10:00:00Z");
    expect(v.ok && v.value.status).toBe("confirmed");
    expect(v.ok && v.value.source).toBe("You told me");
  });
  test("Not this person moves the sightings to somebody else, as tentative evidence", () => {
    for (const e of ["e1", "e2"]) recordEvidence({ personId: oliver.id, factType: "language", value: "Speaks Portuguese.", now: `2026-12-2${e === "e1" ? 4 : 5}T10:00:00Z`, evidence: { source_id: e, source_person_id: null, kind: "observation", modality: "speech_language", encounter_id: e, identity_level: "two_signal", score: 0.9, duration_s: 30 } });
    const id = learnedRows(oliver.id, "language")[0]!.row.id;
    const r = notThisPerson(oliver, id, ["e2"], lucia.id, T);
    expect(r).toEqual({ ok: true, value: { moved: 1 } });
    expect(learnedRows(lucia.id, "language")[0]!.evidence[0]!.identity_level).toBe("tentative");
    expect(learnedRows(oliver.id, "language")[0]!.evidence.map((e) => e.encounter_id)).toEqual(["e1"]);
  });
});

describe("edit: a person rewrites a learned fact", () => {
  const told = () => recordEvidence({ personId: oliver.id, factType: "hobby", value: "Plays video games.", now: T, evidence: { source_id: "t", source_person_id: oliver.id, kind: "initial_assertion", told: "self" } }).recordId!;
  test("the new words are saved as told by you and the old claim is not relearned from watching", () => {
    const id = told();
    const r = editFact(oliver, id, "  Plays board games.  ", "2026-12-25T10:00:00Z");
    expect(r.ok && r.value.text).toBe("Plays board games.");
    expect(listFacts(oliver, oliver.id).facts.map((f) => f.text)).toEqual(["Plays board games."]);
    expect(db.select().from(memoryRecords).where(eq(memoryRecords.id, id)).get()!.beliefStatus).toBe("contradicted");
  });
  test("a change of case only keeps the same record; empty text and another person are refused", () => {
    const id = told();
    const same = editFact(oliver, id, "plays VIDEO games", "2026-12-25T10:00:00Z");
    expect(same.ok && same.value.id).toBe(id);
    expect(editFact(oliver, id, "   ", T).ok).toBe(false);
    for (const other of [sage, lucia]) expect(editFact(other, id, "Plays golf.", T).ok).toBe(false);
  });
  test("over HTTP, the person's own session only", async () => {
    const id = told();
    const signIn = async (personId: string, secret: string) => { const c = new TestClient(); expect((await c.post("/api/auth/verify-secret", { personId, secret })).status).toBe(200); return c; };
    expect((await client.post(`/api/learning/facts/${id}/edit`, { text: "Plays chess." })).status).toBe(404);
    const res = await (await signIn(oliver.id, "adultpin1")).post(`/api/learning/facts/${id}/edit`, { text: "Plays chess." });
    expect(res.status).toBe(200);
    expect(((await res.json()) as { text: string }).text).toBe("Plays chess.");
  });
});
