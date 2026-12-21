import { beforeEach, describe, expect, test } from "bun:test";
import { spokenSpeakerConfirmed, classifyCommitment, COMMITMENT_PROMPT, dueAtFrom, openCommitmentsFor, __setOpenLoopJudgeForTests, maybeRememberCommitment } from "@/lib/openLoops";
import { memoryRecords } from "@/db/schema";
import { db } from "@/db";
import { deliverBrief } from "@/lib/accounts/briefQuiet";
import { owner } from "./support/testAuth";
import { resetDb } from "./reset-db";
import { setHouseholdSettingValue } from "@/lib/settings";

// Every file in one `bun test` process shares @/db, so this file clears the
// tables itself in beforeEach: without it a previous file's people rows make
// the auth setup route skip creating Sage, so owner() hands back undefined.
describe("OPENLOOP-01", () => {
  beforeEach(() => { resetDb(); __setOpenLoopJudgeForTests(null); });
  test("keeps the measured prompt available to the bench", () => expect(COMMITMENT_PROMPT("I will call Monday")).toContain('What they said: "I will call Monday"'));
  test("saves an adult's commitment with due_at", async () => {
    const adult = (await owner()).row;
    __setOpenLoopJudgeForTests(async () => ({ ok: true, text: JSON.stringify({ commitment: true, what: "call the dentist", due: "Monday" }) }));
    const result = await maybeRememberCommitment({ person: adult, band: "adult", surface: "chat", temporary: false, spoken: false, speakerConfirmed: false, text: "I'll call the dentist Monday" });
    expect(result?.category).toBe("commitment");
    expect(result?.due_at).toBeTruthy();
    expect(db.select().from(memoryRecords).where((await import("drizzle-orm")).eq(memoryRecords.id, result!.id)).get()?.dueAt).toBe(result!.due_at);
  });
  test("a spoken commitment is refused while voice.spoken_commitments is off", async () => {
    const adult = (await owner()).row;
    setHouseholdSettingValue("voice.spoken_commitments", false);
    __setOpenLoopJudgeForTests(async () => ({ ok: true, text: JSON.stringify({ commitment: true, what: "call mum", due: "tomorrow" }) }));
    const spoken = { person: adult, band: "adult", surface: "robot", temporary: false, spoken: true, speakerConfirmed: true, text: "I'll call mum tomorrow" };
    expect(await maybeRememberCommitment(spoken)).toBeNull();
    setHouseholdSettingValue("voice.spoken_commitments", true);
    expect(await maybeRememberCommitment(spoken)).not.toBeNull();
  });
  test("stores only confirmed spoken commitments from chat, phone, or robot surfaces", async () => {
    setHouseholdSettingValue("voice.spoken_commitments", true);
    const adult = (await owner()).row;
    __setOpenLoopJudgeForTests(async () => ({ ok: true, text: JSON.stringify({ commitment: true, what: "call mum", due: "tomorrow" }) }));
    const spoken = { person: adult, band: "adult", temporary: false, spoken: true, speakerConfirmed: true, text: "I'll call mum tomorrow" };
    expect(await maybeRememberCommitment({ ...spoken, surface: "robot" })).not.toBeNull();
    __setOpenLoopJudgeForTests(async () => ({ ok: true, text: JSON.stringify({ commitment: true, what: "email mum", due: "tomorrow" }) }));
    expect(await maybeRememberCommitment({ ...spoken, surface: "phone" })).toBeNull(); // R5 allows the exception on a robot only
    expect(await maybeRememberCommitment({ ...spoken, surface: "chat" })).toBeNull();
    expect(await maybeRememberCommitment({ ...spoken, surface: "robot", speakerConfirmed: false })).toBeNull();
    expect(await maybeRememberCommitment({ ...spoken, surface: "robot", speakerConfirmed: false })).toBeNull();
    expect(await maybeRememberCommitment({ ...spoken, surface: "robot", band: "teen" })).toBeNull();
    __setOpenLoopJudgeForTests(async () => ({ ok: true, text: JSON.stringify({ commitment: true, what: "visit dad", due: "tomorrow" }) }));
    expect(await maybeRememberCommitment({ person: adult, band: "adult", surface: "chat", temporary: false, spoken: false, speakerConfirmed: false, text: "I'll visit dad tomorrow" })).not.toBeNull();
  });
  test("spokenSpeakerConfirmed: voice at the confirmed level, voice print on, alone", () => {
    const base = { personId: "p1", evidence: { person: "p1", basis: "voice", level: "confirmed" }, presentJson: JSON.stringify([{ person: "p1", level: "confirmed" }]), voiceMatchOn: true };
    expect(spokenSpeakerConfirmed(base)).toBe(true);
    expect(spokenSpeakerConfirmed({ ...base, evidence: { ...base.evidence, basis: "voice_and_face" } })).toBe(true);
    expect(spokenSpeakerConfirmed({ ...base, evidence: { ...base.evidence, basis: "face" } })).toBe(false);
    expect(spokenSpeakerConfirmed({ ...base, evidence: { ...base.evidence, basis: "claimed" } })).toBe(false);
    expect(spokenSpeakerConfirmed({ ...base, evidence: { ...base.evidence, level: "likely" } })).toBe(false);
    expect(spokenSpeakerConfirmed({ ...base, evidence: { ...base.evidence, person: "p2" } })).toBe(false);
    expect(spokenSpeakerConfirmed({ ...base, voiceMatchOn: false })).toBe(false);
    expect(spokenSpeakerConfirmed({ ...base, presentJson: JSON.stringify([{ person: "p1", level: "confirmed" }, { person: null, level: "unknown" }]) })).toBe(false);
    expect(spokenSpeakerConfirmed({ ...base, presentJson: null })).toBe(false);
    expect(spokenSpeakerConfirmed({ ...base, presentJson: "{bad" })).toBe(false);
    expect(spokenSpeakerConfirmed({ ...base, evidence: null })).toBe(false);
  });
  test("rejects past events and questions", async () => {
    const adult = (await owner()).row;
    __setOpenLoopJudgeForTests(async () => ({ ok: true, text: JSON.stringify({ commitment: false, what: "", due: "" }) }));
    expect(await maybeRememberCommitment({ person: adult, band: "adult", surface: "chat", temporary: false, spoken: false, speakerConfirmed: false, text: "I called the dentist Monday" })).toBeNull();
    expect(await maybeRememberCommitment({ person: adult, band: "adult", surface: "chat", temporary: false, spoken: false, speakerConfirmed: false, text: "Should I call the dentist?" })).toBeNull();
  });
  test("never saves for child or teen and ignores bad JSON", async () => {
    const adult = (await owner()).row;
    __setOpenLoopJudgeForTests(async () => ({ ok: true, text: '{bad' }));
    expect(await maybeRememberCommitment({ person: adult, band: "child", surface: "chat", temporary: false, spoken: false, speakerConfirmed: false, text: "I'll call" })).toBeNull();
    expect(await maybeRememberCommitment({ person: adult, band: "teen", surface: "chat", temporary: false, spoken: false, speakerConfirmed: false, text: "I'll call" })).toBeNull();
    expect(await maybeRememberCommitment({ person: adult, band: "adult", surface: "chat", temporary: false, spoken: false, speakerConfirmed: false, text: "I'll call" })).toBeNull();
  });
  test("a quiet morning still names a due commitment", async () => {
    const sent: string[] = [];
    const out = await deliverBrief({ nothing_new: true, summary: "", items: [] }, [], "owner-a", async (_t, vars) => { sent.push(vars.text ?? ""); }, [{ text: "Sage plans to call", due_at: null }]);
    expect(out.sent).toBe(true);
    expect(sent[0]).toContain("Sage plans to call");
  });
  test("only clear days become dates", () => {
    const now = new Date(2026, 11, 19, 12);
    expect(dueAtFrom("next Tuesday", now)).toBe(new Date(2026, 11, 22, 9).toISOString());
    expect(dueAtFrom("tonight", now)).toBe(new Date(2026, 11, 19, 9).toISOString());
    expect(dueAtFrom("the 14th", now)).toBeNull();
    expect(dueAtFrom("1", now)).toBeNull();
  });
  test("offers only commitments due within a day, never the same one twice", async () => {
    const adult = (await owner()).row;
    __setOpenLoopJudgeForTests(async () => ({ ok: true, text: JSON.stringify({ commitment: true, what: "water the plants", due: "tomorrow" }) }));
    const input = { person: adult, band: "adult", surface: "chat", temporary: false, spoken: false, speakerConfirmed: false, text: "I'll water the plants tomorrow" };
    expect(await maybeRememberCommitment(input)).not.toBeNull();
    expect(await maybeRememberCommitment(input)).toBeNull();
    expect(openCommitmentsFor(adult.id).map((row) => row.text).some((text) => text.includes("water the plants"))).toBe(true);
    expect(openCommitmentsFor(adult.id, new Date(Date.now() + 10 * 24 * 3_600_000))).toEqual([]);
  });
  test("classifies only valid JSON", () => expect(classifyCommitment("not json")).toBeNull());
  test("morning note offers an open commitment only to its owner", async () => {
    const sent: Array<{ personId: string; vars: Record<string, string> }> = [];
    const notify = async (_type: string, vars: Record<string, string>, personId: string) => { sent.push({ personId, vars }); };
    const commitment = { text: "Sage plans to call the dentist", due_at: "2027-01-04T14:00:00.000Z" };
    await deliverBrief({ nothing_new: false, summary: "", items: [] }, [], "owner-a", notify, [commitment]);
    await deliverBrief({ nothing_new: false, summary: "", items: [] }, [], "owner-b", notify, []);
    expect(sent[0]!.vars.text).toContain("You can set a reminder.");
    expect(sent[0]!.vars.reminder_items).toContain("call the dentist");
    expect(sent[0]!.vars.reply_items).toBeUndefined();
    expect(sent[1]!.vars.text).not.toContain("call the dentist");
  });
});
