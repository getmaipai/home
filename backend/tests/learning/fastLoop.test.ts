// CL-FAST-01 (T1 to T6, T29): names and language, learned in the moment through the same entry the voice path calls (hearLine) and read back
// through the same line the next turn's prompt gets (learningLine). Synthetic data only; personas from the roster.
import { beforeEach, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { memoryRecords, people } from "@/db/schema";
import { TestClient } from "../client";
import { resetDb } from "../reset-db";
import { __resetSettingsCacheForTests, setHouseholdSettingValue } from "@/lib/settings";
import { hearLine, learningLine, replyLanguageBelief, resetWorkingMemory, type HeardLine } from "@/lib/learning/fastLoop";
import { learnedRows } from "@/lib/learning/evidenceWriter";
import type { PersonRow } from "@/types";

let client: TestClient;
let lucia: PersonRow;
const ms = (iso: string) => Date.parse(iso);
const pt = (at: string, enc: string, x: Partial<HeardLine> = {}): HeardLine => ({ personId: lucia.id, text: "Bom dia, tudo bem com voce hoje", language: "pt", languageScore: 0.93, seconds: 4, live: true, identity: "two_signal", encounterId: enc, turnId: `t-${at}-${Math.random()}`, now: at, ...x });
const rowsOf = () => learnedRows(lucia.id, "language");

beforeEach(async () => {
  resetDb(); resetWorkingMemory();
  client = new TestClient();
  expect((await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" })).status).toBe(201);
  const made = await (await client.post("/api/people", { displayName: "Lucia", role: "adult", secret: "adultpin1" })).json() as { id?: string; person?: { id: string } };
  lucia = db.select().from(people).where(eq(people.displayName, "Lucia")).get()! as PersonRow;
  expect(made).toBeTruthy();
  expect(setHouseholdSettingValue("learning.enabled", true).ok).toBe(true);
  __resetSettingsCacheForTests();
});

describe("T1: the first Portuguese sentence", () => {
  test("the next reply switches and the guess is on disk, encrypted, before that reply", () => {
    const at = "2026-12-24T19:10:05Z";
    const r = hearLine(pt(at, "e1"));
    expect(r.language?.written).toBe(true);
    expect(replyLanguageBelief(lucia.id, ms(at))).toBe("pt");
    expect(learningLine(lucia.id, ms(at))).toContain("Portuguese");
    const raw = db.select().from(memoryRecords).all().filter((m) => m.factType === "language");
    expect(raw).toHaveLength(1);
    expect(raw[0]!.beliefStatus).toBe("seen_once");
    expect(raw[0]!.text.startsWith("enc1:")).toBe(true);
    expect(raw[0]!.status).toBe("archived");
    expect(raw[0]!.confidenceEvidence).not.toContain("speech_language");
    expect(rowsOf()[0]!.text).toBe("Speaks Portuguese.");
  });
  test("off by default: nothing is learned and the prompt is unchanged", () => {
    setHouseholdSettingValue("learning.enabled", false); __resetSettingsCacheForTests();
    hearLine(pt("2026-12-24T19:10:05Z", "e1"));
    expect(rowsOf()).toHaveLength(0);
    expect(learningLine(lucia.id, ms("2026-12-24T19:10:05Z"))).toBe("");
  });
});

describe("T2 and T3: candidate in the encounter, confirmed on day 3, no consolidation", () => {
  test("candidate at 0.82 by the end of day 1; confirmed within the second day's 20th second", () => {
    hearLine(pt("2026-12-24T19:10:05Z", "e1"));
    for (const m of ["10:30", "10:50", "11:10", "11:30", "11:50"]) hearLine(pt(`2026-12-24T19:${m.slice(0, 2)}:${m.slice(3)}Z`, "e1", { seconds: 7, repliedIn: "pt" }));
    const d1 = rowsOf()[0]!.row;
    expect(d1.beliefStatus).toBe("candidate");
    expect(d1.factConfidence!).toBeCloseTo(0.82, 2);
    expect(d1.status).toBe("active");
    expect(d1.text).toBe("Speaks Portuguese.");
    hearLine(pt("2026-12-26T08:30:02Z", "e3", { seconds: 12 }));
    expect(rowsOf()[0]!.row.beliefStatus).toBe("candidate");
    hearLine(pt("2026-12-26T08:31:00Z", "e3", { seconds: 10 }));
    const d3 = rowsOf()[0]!.row;
    expect(d3.beliefStatus).toBe("confirmed");
    expect(d3.origin).toBe("observed");
    expect(d3.factConfidence!).toBeGreaterThan(0.95);
  });
});

describe("T4: playback", () => {
  test("Portuguese TV audio while Lucia is silent: no belief, no evidence, the reply language is unchanged", () => {
    const at = "2026-12-24T19:10:05Z";
    expect(hearLine(pt(at, "e1", { live: false })).ignored).toBe("not a live person");
    expect(rowsOf()).toHaveLength(0);
    expect(replyLanguageBelief(lucia.id, ms(at))).toBeUndefined();
    expect(learningLine(lucia.id, ms(at))).toBe("");
  });
  test("one stray word, or a weak reading, changes nothing", () => {
    hearLine(pt("2026-12-24T19:10:05Z", "e1", { seconds: 1.2 }));
    hearLine(pt("2026-12-24T19:10:20Z", "e1", { languageScore: 0.6 }));
    expect(rowsOf()).toHaveLength(0);
  });
});

describe("T5: forty utterances in one evening", () => {
  test("confidence equals one capped group", () => {
    for (let i = 0; i < 40; i++) hearLine(pt(`2026-12-24T19:${String(10 + Math.floor(i / 4)).padStart(2, "0")}:0${i % 4}Z`, "e1"));
    const row = rowsOf()[0]!.row;
    expect(row.factConfidence!).toBeCloseTo(0.5, 2);
    expect(row.beliefStatus).toBe("seen_once");
  });
});

describe("T6: a name, usable on the next sentence", () => {
  test("'My name is Marlow' from a bound speaker: the next sentence uses it and the told fact is confirmed", () => {
    const at = "2026-12-24T19:10:05Z";
    const r = hearLine({ personId: lucia.id, text: "My name is Marlow", language: "en", languageScore: 0.95, seconds: 2, live: true, identity: "single", encounterId: "e1", turnId: "t1", now: at });
    expect(r.name).toEqual({ value: "Marlow", written: true });
    expect(learningLine(lucia.id, ms(at) + 3000)).toContain("name is Marlow");
    const name = learnedRows(lucia.id, "name")[0]!;
    expect(name.text).toBe("Called Marlow.");
    expect(name.row.beliefStatus).toBe("confirmed");
    expect(name.row.origin).toBe("told_self");
  });
  test("a name is never learned from observation", () => {
    // Only told evidence can write a name; the writer refuses anything else.
    const { recordEvidence } = require("@/lib/learning/evidenceWriter") as typeof import("@/lib/learning/evidenceWriter");
    const r = recordEvidence({ personId: lucia.id, factType: "name", value: "Called Marlow.", now: "2026-12-24T19:10:05Z", evidence: { source_id: "s", source_person_id: null, kind: "observation", modality: "vision_text", identity_level: "two_signal" } });
    expect(r.written).toBe(false);
  });
});

describe("T29: one misread utterance", () => {
  test("the reply after it is back in the right language and no durable status changed", () => {
    hearLine(pt("2026-12-24T19:10:05Z", "e1"));
    const before = rowsOf()[0]!.row.beliefStatus;
    // A misread: the engine says English at 0.93 for what was Portuguese. The next real utterance reads Portuguese again.
    hearLine(pt("2026-12-24T19:10:30Z", "e1", { language: "en", text: "Bom dia" }));
    expect(replyLanguageBelief(lucia.id, ms("2026-12-24T19:10:31Z"))).toBe("en");
    hearLine(pt("2026-12-24T19:10:50Z", "e1"));
    expect(replyLanguageBelief(lucia.id, ms("2026-12-24T19:10:51Z"))).toBe("pt");
    expect(rowsOf().find((r) => r.text === "Speaks Portuguese.")!.row.beliefStatus).toBe(before === "seen_once" ? "seen_once" : before);
    expect(learningLine(lucia.id, ms("2026-12-24T19:10:51Z"))).toContain("Portuguese");
  });
});

describe("who may be learned about", () => {
  test("a child or a guest: told facts only, an observed language writes nothing", async () => {
    await client.post("/api/people", { displayName: "Rin", role: "child", secret: "adultpin1" });
    const child = db.select().from(people).where(eq(people.displayName, "Rin")).get()!;
    expect(hearLine(pt("2026-12-24T19:10:05Z", "e1", { personId: child.id })).language?.written).toBe(false);
    expect(learnedRows(child.id)).toHaveLength(0);
  });
});
