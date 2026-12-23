import { beforeEach, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { codingSessions, conversationTurns, people, toolAudit } from "@/db/schema";
import { appendCodingMessage, type CodingPart } from "@/lib/codingTranscript";
import { ensureWorkspaceConversation } from "@/lib/codeWorkspaceConversations";
import { codeTranscriptShadow, setCodeTranscriptShadowForTest } from "@/lib/codingTranscriptImport";
import { createTranscriptMoveJob, startTranscriptMoveJob } from "@/lib/codingTranscriptJob";
import { runTranscriptMove, transcriptMoveCounts } from "@/lib/codingTranscriptMove";
import { setHouseholdSettingValue } from "@/lib/settings";
import { getRegistryKey } from "@/lib/settingsRegistry";
import type { PersonRow } from "@/types";
import { resetDb } from "./reset-db";

const now = "2026-12-22T12:00:00.000Z";
function person(id: string, role: "owner" | "adult" = "owner") {
  db.insert(people).values({ id, displayName: id, role, avatarSeed: id, source: "local", createdAt: now, updatedAt: now, hlc: "1:0:test" }).run();
  return db.select().from(people).where(eq(people.id, id)).get()! as PersonRow;
}
function session(id: string, personId: string) {
  db.insert(codingSessions).values({ id, personId, title: id, repo: {}, environmentId: "local", mode: "ask", state: "idle", tier: "standard", network: { policy: "none", hosts: [] }, mounts: [], usage: { input_tokens: 0, output_tokens: 0 }, changes: { files: 0, additions: 0, deletions: 0 }, createdAt: now, lastActivityAt: now, provenance: "test", hlc: "1:0:test", updatedAt: now, deletedAt: null }).run();
  ensureWorkspaceConversation(admin, id);
}
const msg = (sid: string, role: "user" | "agent", ...parts: CodingPart[]) => appendCodingMessage({ sessionId: sid, personId: admin.id, role, parts });
const auditLines = () => db.select().from(toolAudit).all().map((row) => row.action);

let admin: PersonRow;
function fixture() {
  admin = person("person-job-admin-aaaaaaaaaaaa");
  for (const id of ["s-a", "s-b", "s-c"]) { session(id, admin.id); msg(id, "user", { type: "text", text: `q ${id}` }); msg(id, "agent", { type: "text", text: `a ${id}` }); }
}
beforeEach(() => { resetDb(); setCodeTranscriptShadowForTest(null); setHouseholdSettingValue("coding.enabled", true); setHouseholdSettingValue("coding.adults_by_default", true); });

describe("the transcript shadow setting", () => {
  test("is a household boolean, off by default, with plain help, and drives the shadow flag", () => {
    const key = getRegistryKey("coding.transcript_shadow")!;
    expect(key).toMatchObject({ scope: "household", selector: "boolean", default: false });
    expect(key.help).toContain("old messages stay untouched");
    expect(codeTranscriptShadow()).toBe(false);
    setHouseholdSettingValue("coding.transcript_shadow", true);
    expect(codeTranscriptShadow()).toBe(true);
    setCodeTranscriptShadowForTest(false);
    expect(codeTranscriptShadow()).toBe(false);
  });
});

describe("the hub transcript job", () => {
  test("does nothing while the setting is off", () => {
    fixture();
    const job = createTranscriptMoveJob({ batch: 1 });
    expect(job.tick()).toBe("off");
    expect(db.select().from(conversationTurns).all()).toHaveLength(0);
    expect(auditLines()).toHaveLength(0);
  });
  test("one batch per tick, the cursor advances and wraps, completion is written once, then it idles", () => {
    fixture(); setHouseholdSettingValue("coding.transcript_shadow", true);
    const job = createTranscriptMoveJob({ batch: 1 });
    expect(job.tick()).toBe("ran"); expect(job.state().cursor).toBe("s-a");
    expect(db.select().from(conversationTurns).all()).toHaveLength(1);
    expect(job.tick()).toBe("ran"); expect(job.state().cursor).toBe("s-b");
    expect(job.tick()).toBe("ran"); expect(job.state().cursor).toBe("s-c");
    expect(db.select().from(conversationTurns).all()).toHaveLength(3);
    expect(job.tick()).toBe("completed"); // the empty page after s-c ends the pass
    expect(job.state()).toMatchObject({ cursor: null, completed: true });
    expect(auditLines().filter((line) => line.includes("move complete"))).toHaveLength(1);
    expect(auditLines().every((line) => line.includes("by=hub-job"))).toBe(true);
    expect(auditLines().find((line) => line.startsWith("run"))).toContain("equality=mapper+source_text");
    const rows = auditLines().length;
    expect(job.tick()).toBe("idle"); expect(job.tick()).toBe("idle");
    expect(auditLines()).toHaveLength(rows);
  });
  test("a new session re-arms an idle job; toggling the setting off then on does too", () => {
    fixture(); setHouseholdSettingValue("coding.transcript_shadow", true);
    const job = createTranscriptMoveJob({ batch: 50 });
    expect(job.tick()).toBe("completed"); // one batch covers all three and ends the pass
    expect(job.tick()).toBe("idle");
    session("s-d", admin.id); msg("s-d", "user", { type: "text", text: "new" }); msg("s-d", "agent", { type: "text", text: "reply" });
    expect(job.tick()).toBe("completed");
    expect(db.select().from(conversationTurns).all()).toHaveLength(4);
    expect(job.tick()).toBe("idle");
    setHouseholdSettingValue("coding.transcript_shadow", false); expect(job.tick()).toBe("off");
    setHouseholdSettingValue("coding.transcript_shadow", true); expect(job.tick()).toBe("completed");
    expect(auditLines().filter((line) => line.includes("move complete"))).toHaveLength(3);
  });
  test("switching the setting off mid-pass stops it and the next pass starts from the beginning", () => {
    fixture(); setHouseholdSettingValue("coding.transcript_shadow", true);
    const job = createTranscriptMoveJob({ batch: 1 });
    job.tick(); job.tick(); expect(job.state().cursor).toBe("s-b");
    setHouseholdSettingValue("coding.transcript_shadow", false);
    expect(job.tick()).toBe("off"); expect(job.state().cursor).toBeNull();
    const turns = db.select().from(conversationTurns).all().length;
    expect(job.tick()).toBe("off"); expect(db.select().from(conversationTurns).all()).toHaveLength(turns);
    setHouseholdSettingValue("coding.transcript_shadow", true);
    job.tick(); expect(job.state().cursor).toBe("s-a");
  });
  test("a pass with a mismatch does not complete; it wraps and tries again", () => {
    fixture(); setHouseholdSettingValue("coding.transcript_shadow", true);
    const job = createTranscriptMoveJob({ batch: 50, run: (actor, opts) => ({ ...runTranscriptMove(actor, opts), mismatches: 1 }) });
    expect(job.tick()).toBe("ran"); expect(job.state().completed).toBe(false);
    expect(auditLines().filter((line) => line.includes("move complete"))).toHaveLength(0);
  });
  test("never overlaps itself, and never throws out of a tick", () => {
    fixture(); setHouseholdSettingValue("coding.transcript_shadow", true);
    let inner = "";
    const job: ReturnType<typeof createTranscriptMoveJob> = createTranscriptMoveJob({ batch: 1, run: (actor, opts) => { inner = job.tick(); return runTranscriptMove(actor, opts); } });
    expect(job.tick()).toBe("ran"); expect(inner).toBe("busy");
    const broken = createTranscriptMoveJob({ run: () => { throw new Error("boom"); } });
    expect(broken.tick()).toBe("error"); expect(broken.tick()).toBe("error");
  });
  test("the timer waits the delay, ticks every interval, swallows errors and close() clears both", () => {
    const calls: string[] = []; const handles: { fn: () => void; ms: number; kind: string; cleared: boolean }[] = [];
    const timers = {
      setTimeout: (fn: () => void, ms: number) => { const h = { fn, ms, kind: "timeout", cleared: false }; handles.push(h); return h; },
      setInterval: (fn: () => void, ms: number) => { const h = { fn, ms, kind: "interval", cleared: false }; handles.push(h); return h; },
      clearTimeout: (h: unknown) => { (h as { cleared: boolean }).cleared = true; }, clearInterval: (h: unknown) => { (h as { cleared: boolean }).cleared = true; },
    };
    const job = startTranscriptMoveJob({ delayMs: 10, intervalMs: 20, timers, job: { tick: () => { calls.push("tick"); throw new Error("x"); } } });
    expect(handles).toHaveLength(1); expect(handles[0]).toMatchObject({ kind: "timeout", ms: 10 });
    handles[0]!.fn(); expect(calls).toHaveLength(1);
    expect(handles[1]).toMatchObject({ kind: "interval", ms: 20 });
    handles[1]!.fn(); expect(calls).toHaveLength(2);
    job.close(); expect(handles.every((h) => h.cleared)).toBe(true);
  });
});

describe("the independent source-text check", () => {
  test("equals the stored text on a text-only fixture, counts tool parts without comparing, and a corrupted turn is flagged by both checks", () => {
    admin = person("person-job-admin-aaaaaaaaaaaa");
    session("s-x", admin.id);
    msg("s-x", "user", { type: "text", text: "plain question" }); msg("s-x", "agent", { type: "text", text: "plain answer" });
    msg("s-x", "user", { type: "text", text: "run it" }); msg("s-x", "agent", { type: "tool", tool: "command", status: "done", summary: "ran tests", exit_code: 0, output: "ok" });
    setCodeTranscriptShadowForTest(true);
    const run = runTranscriptMove(admin, { by: "hub-job" });
    expect(run).toMatchObject({ mismatches: 0, textMismatches: 0, textEqual: true });
    const clean = transcriptMoveCounts();
    expect(clean).toMatchObject({ textTurnsCompared: 1, nonTextTurnsCounted: 1, textMismatched: 0 });
    expect(clean.sourceTextChecksum).toBe(clean.storedTextChecksum);
    expect(clean.sourceTextChecksum).not.toBe("");
    db.update(conversationTurns).set({ replyText: "tampered" }).where(eq(conversationTurns.id, "coding:s-x:1")).run();
    const bad = transcriptMoveCounts();
    expect(bad.textMismatched).toBe(1); // the independent check
    expect(bad.mismatched).toBe(1); // the mapper check sees it too, and the turn counts once
    expect(bad.storedChecksum).not.toBe(bad.expectedChecksum);
    expect(bad.sourceTextChecksum).not.toBe(bad.storedTextChecksum);
    expect(db.select().from(toolAudit).all()[0]!.action).toContain("by=hub-job");
  });
});
