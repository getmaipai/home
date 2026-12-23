import { beforeEach, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { codingMessages, codingSessions, conversationTurns, conversations, people, toolAudit } from "@/db/schema";
import { appendCodingMessage, type CodingPart } from "@/lib/codingTranscript";
import { ensureWorkspaceConversation } from "@/lib/codeWorkspaceConversations";
import { setCodeTranscriptShadowForTest } from "@/lib/codingTranscriptImport";
import { __setMoveByteBudgetForTests, recentTranscriptMoveAudit, runTranscriptMove, transcriptMoveCounts, undoTranscriptMove } from "@/lib/codingTranscriptMove";
import { invalidateSessionCacheForPerson } from "@/middleware/auth";
import { setHouseholdSettingValue } from "@/lib/settings";
import type { PersonRow } from "@/types";
import { TestClient } from "./client";
import { resetDb } from "./reset-db";

const now = "2026-12-22T12:00:00.000Z";
function person(id: string, role: "owner" | "adult" = "owner") {
  db.insert(people).values({ id, displayName: id, role, avatarSeed: id, source: "local", createdAt: now, updatedAt: now, hlc: "1:0:test" }).run();
  return db.select().from(people).where(eq(people.id, id)).get()! as PersonRow;
}
function session(id: string, personId: string) {
  db.insert(codingSessions).values({ id, personId, title: id, repo: {}, environmentId: "local", mode: "ask", state: "idle", tier: "standard", network: { policy: "none", hosts: [] }, mounts: [], usage: { input_tokens: 0, output_tokens: 0 }, changes: { files: 0, additions: 0, deletions: 0 }, createdAt: now, lastActivityAt: now, provenance: "test", hlc: "1:0:test", updatedAt: now, deletedAt: null }).run();
}
const msg = (sid: string, pid: string, role: "user" | "agent", ...parts: CodingPart[]) => appendCodingMessage({ sessionId: sid, personId: pid, role, parts });
const rowCounts = () => ({ turns: db.select().from(conversationTurns).all().length, messages: db.select().from(codingMessages).all().length, audit: db.select().from(toolAudit).all().length, convs: db.select().from(conversations).all().length });

let admin: PersonRow;
function fixture() {
  admin = person("person-move-admin-aaaaaaaaaaa");
  session("s-rich", admin.id); ensureWorkspaceConversation(admin, "s-rich");
  msg("s-rich", admin.id, "user", { type: "text", text: "look at this" });
  msg("s-rich", admin.id, "agent", { type: "text", text: "On it." }, { type: "tool", tool: "command", status: "done", summary: "ran tests", exit_code: 0, output: "ok" }, { type: "changes", files: [{ path: "a.ts", additions: 1, deletions: 0 }], total: 1 });
  msg("s-rich", admin.id, "user", { type: "text", text: "and an image" });
  msg("s-rich", admin.id, "agent", { type: "text", text: "Seen." });
  session("s-tail", admin.id); ensureWorkspaceConversation(admin, "s-tail");
  msg("s-tail", admin.id, "user", { type: "text", text: "one" }); msg("s-tail", admin.id, "agent", { type: "text", text: "first" });
  session("s-bare", admin.id); // no conversation: never walked
}
beforeEach(() => { resetDb(); setCodeTranscriptShadowForTest(false); setHouseholdSettingValue("coding.enabled", true); setHouseholdSettingValue("coding.adults_by_default", true); });

describe("transcript move runner and counts", () => {
  test("before and after counts, checksums and one counts-only audit row", () => {
    fixture(); setCodeTranscriptShadowForTest(true);
    const before = transcriptMoveCounts();
    expect(before).toMatchObject({ sessionsSeen: 2, messages: 6, expectedTurns: 3, turns: 0, tailMissing: 3, matching: 0, mismatched: 0 });
    const auditBefore = rowCounts().audit;
    const run = runTranscriptMove(admin);
    expect(run).toMatchObject({ ran: true, sessionsSeen: 2, sessionsImported: 2, messages: 6, turnsBefore: 0, turnsAfter: 3, mismatches: 0, tailMissing: 0, errors: 0, nextAfter: null });
    expect(run.storedChecksumAfter).toBe(run.expectedChecksum);
    expect(run.storedChecksumBefore).not.toBe(run.expectedChecksum);
    expect(rowCounts().audit).toBe(auditBefore + 1);
    const row = db.select().from(toolAudit).where(eq(toolAudit.id, run.auditId!)).get()!;
    expect(row).toMatchObject({ tool: "transcript_move", decision: "do", count: 3 });
    expect(row.action).toContain("seen=2 imported=2 messages=6 turns_before=0 turns_after=3");
    expect(row.action).not.toContain("look at this");
    expect(recentTranscriptMoveAudit(5)[0]!.line).toBe(row.action);
  });
  test("a partial tail: a re-run adds only the tail, sources stay byte for byte", () => {
    fixture(); setCodeTranscriptShadowForTest(true);
    const first = runTranscriptMove(admin);
    const sourceBefore = JSON.stringify(db.select().from(codingMessages).all());
    msg("s-tail", admin.id, "user", { type: "text", text: "two" }); msg("s-tail", admin.id, "agent", { type: "text", text: "second" });
    expect(transcriptMoveCounts().tailMissing).toBe(1);
    const again = runTranscriptMove(admin);
    expect(again).toMatchObject({ turnsBefore: 3, turnsAfter: 4, sessionsImported: 1, mismatches: 0, tailMissing: 0 });
    const idle = runTranscriptMove(admin);
    expect(idle).toMatchObject({ turnsBefore: 4, turnsAfter: 4, sessionsImported: 0 });
    expect(idle.sourceChecksum).not.toBe(first.sourceChecksum);
    expect(transcriptMoveCounts().sourceChecksum).toBe(idle.sourceChecksum);
  });
  test("the parts checksum covers the stored part JSON byte for byte and does not move on a run", () => {
    fixture(); setCodeTranscriptShadowForTest(true);
    const a = transcriptMoveCounts(); runTranscriptMove(admin); const b = transcriptMoveCounts();
    expect(b.sourceChecksum).toBe(a.sourceChecksum); expect(b.partsBytes).toBe(a.partsBytes); expect(b.partsBytes).toBeGreaterThan(0);
    expect(b.storedChecksum).toBe(b.expectedChecksum);
  });
  test("a deliberately corrupted turn shows as mismatched", () => {
    fixture(); setCodeTranscriptShadowForTest(true); runTranscriptMove(admin);
    const turn = db.select().from(conversationTurns).where(eq(conversationTurns.id, "coding:s-tail:1")).get()!;
    db.update(conversationTurns).set({ replyText: "tampered" }).where(eq(conversationTurns.id, turn.id)).run();
    const report = transcriptMoveCounts();
    expect(report).toMatchObject({ mismatched: 1, matching: 2 });
    expect(report.storedChecksum).not.toBe(report.expectedChecksum);
    expect(report.sessions.find((s) => s.sessionId === "s-tail")).toMatchObject({ mismatched: 1 });
  });
  test("bounded and resumable: a batch of one hands back where to continue", () => {
    fixture(); setCodeTranscriptShadowForTest(true);
    const one = runTranscriptMove(admin, { limit: 1 });
    expect(one).toMatchObject({ sessionsSeen: 1, nextAfter: "s-rich" });
    const two = runTranscriptMove(admin, { limit: 1, after: one.nextAfter });
    expect(two).toMatchObject({ sessionsSeen: 1 });
    const three = runTranscriptMove(admin, { limit: 1, after: two.nextAfter });
    expect(three).toMatchObject({ sessionsSeen: 0, nextAfter: null });
    expect(rowCounts().turns).toBe(3);
  });
  test("flag off: nothing runs, nothing is written, not even an audit row", () => {
    fixture(); const before = rowCounts();
    const run = runTranscriptMove(admin);
    expect(run).toMatchObject({ ran: false, auditId: null }); expect(run.reason).toContain("off");
    expect(rowCounts()).toEqual(before);
  });
  test("the counts report writes nothing", () => {
    fixture(); const before = rowCounts();
    transcriptMoveCounts(); transcriptMoveCounts({ limit: 1 });
    expect(rowCounts()).toEqual(before);
  });
});

describe("transcript move rollback", () => {
  test("removes only the imported turns; a normal chat, the conversation and coding_messages stay; a second run is a no-op", () => {
    fixture(); setCodeTranscriptShadowForTest(true); runTranscriptMove(admin);
    const normal = db.insert(conversations).values({ id: "conv-normal", personId: admin.id, surface: "chat", title: "chat", createdAt: now, updatedAt: now, hlc: "1:0:test" } as never).returning().get();
    db.insert(conversationTurns).values({ id: "turn-normal", personId: admin.id, surface: "chat", conversationId: normal.id, userText: "hi", replyText: "hello", answeredBy: null, source: "model", safetyFlagged: false, safetyAction: "allow", bare: false, minorSpeaker: false, createdAt: now, judgeStatus: "done", status: "done", hlc: "1:0:test" }).run();
    const msgs = JSON.stringify(db.select().from(codingMessages).all()); const convs = rowCounts().convs;
    const undo = undoTranscriptMove(admin, "s-tail");
    expect(undo).toMatchObject({ removed: 1, kept: 0 });
    expect(db.select().from(conversationTurns).all().map((r) => r.id).sort()).toEqual(["coding:s-rich:1", "coding:s-rich:3", "turn-normal"]);
    expect(undoTranscriptMove(admin)).toMatchObject({ removed: 2, kept: 0 });
    expect(db.select().from(conversationTurns).all().map((r) => r.id)).toEqual(["turn-normal"]);
    expect(undoTranscriptMove(admin)).toMatchObject({ removed: 0 });
    expect(JSON.stringify(db.select().from(codingMessages).all())).toBe(msgs);
    expect(rowCounts().convs).toBe(convs + 0);
    expect(db.select().from(toolAudit).where(eq(toolAudit.decision, "undo")).all()).toHaveLength(3);
    // and the move can run again after a rollback
    expect(runTranscriptMove(admin)).toMatchObject({ turnsBefore: 0, turnsAfter: 3 });
  });
});

describe("transcript move routes", () => {
  let client: TestClient;
  beforeEach(async () => {
    client = new TestClient();
    await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
    admin = db.select().from(people).where(eq(people.displayName, "Sage")).get()! as PersonRow;
    session("s-route", admin.id); ensureWorkspaceConversation(admin, "s-route");
    msg("s-route", admin.id, "user", { type: "text", text: "q" }); msg("s-route", admin.id, "agent", { type: "text", text: "a" });
  });
  test("GET reads the counts and the audit trail and writes nothing", async () => {
    const before = rowCounts();
    const res = await client.get("/api/code/transcript-move");
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ shadow: false, sessionsSeen: 1, messages: 2, expectedTurns: 1, turns: 0, tailMissing: 1, audit: [] });
    expect(rowCounts()).toEqual(before);
  });
  test("POST with the flag off answers plainly and runs nothing", async () => {
    const before = rowCounts();
    const res = await client.post("/api/code/transcript-move", {});
    expect(res.status).toBe(200);
    const body = await res.json() as { ran: boolean; reason: string };
    expect(body.ran).toBe(false); expect(body.reason).toContain("shadow period is off");
    expect(rowCounts()).toEqual(before);
  });
  test("POST with the flag on runs one batch, logs the audit row, and GET shows it", async () => {
    setCodeTranscriptShadowForTest(true);
    const res = await client.post("/api/code/transcript-move", { limit: 5 });
    expect(await res.json()).toMatchObject({ ran: true, sessionsSeen: 1, turnsAfter: 1, mismatches: 0 });
    const report = await (await client.get("/api/code/transcript-move")).json() as { matching: number; audit: { line: string }[] };
    expect(report.matching).toBe(1); expect(report.audit[0]!.line).toContain("turns_after=1");
  });
  test("a non-admin is refused on both routes", async () => {
    db.update(people).set({ role: "adult" }).where(eq(people.id, admin.id)).run(); invalidateSessionCacheForPerson(admin.id);
    setCodeTranscriptShadowForTest(true); const before = rowCounts();
    expect((await client.get("/api/code/transcript-move")).status).toBe(403);
    expect((await client.post("/api/code/transcript-move", {})).status).toBe(403);
    expect(rowCounts()).toEqual(before);
  });
});

describe("a batch is bounded by the bytes it loads, not only by the number of sessions (hub memory, 2026-12-23)", () => {
  test("sessions past the byte budget wait for the next batch, and the pass still moves every turn", () => {
    admin = person("person-move-budget-aaaaaaaaaaa"); setCodeTranscriptShadowForTest(true);
    const filler = "z".repeat(3000);
    for (const id of ["b1", "b2", "b3"]) { session(id, admin.id); ensureWorkspaceConversation(admin, id); msg(id, admin.id, "user", { type: "text", text: `ask ${filler}` }); msg(id, admin.id, "agent", { type: "text", text: "ok" }); }
    __setMoveByteBudgetForTests(5000);
    try {
      const first = runTranscriptMove(admin, { limit: 25 });
      expect(first.sessionsSeen).toBe(1);
      expect(first.nextAfter).toBe("b1");
      const second = runTranscriptMove(admin, { limit: 25, after: first.nextAfter });
      expect(second).toMatchObject({ sessionsSeen: 1, nextAfter: "b2" });
      const third = runTranscriptMove(admin, { limit: 25, after: second.nextAfter });
      expect(third).toMatchObject({ sessionsSeen: 1, nextAfter: null, mismatches: 0, tailMissing: 0 });
      expect(rowCounts().turns).toBe(3);
    } finally { __setMoveByteBudgetForTests(null); }
  });
  test("one session larger than the budget still moves, alone", () => {
    admin = person("person-move-budget-bbbbbbbbbbb"); setCodeTranscriptShadowForTest(true);
    session("c1", admin.id); ensureWorkspaceConversation(admin, "c1"); msg("c1", admin.id, "user", { type: "text", text: "q ".repeat(4000) }); msg("c1", admin.id, "agent", { type: "text", text: "a" });
    __setMoveByteBudgetForTests(100);
    try { expect(runTranscriptMove(admin)).toMatchObject({ sessionsSeen: 1, sessionsImported: 1, nextAfter: null }); } finally { __setMoveByteBudgetForTests(null); }
  });
});
