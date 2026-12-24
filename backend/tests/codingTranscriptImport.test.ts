import { beforeEach, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { codingMessages, codingSessions, conversationTurns, conversations, people } from "@/db/schema";
import { appendCodingMessage } from "@/lib/codingTranscript";
import { ensureWorkspaceConversation } from "@/lib/codeWorkspaceConversations";
import { importCodingTranscript, setCodeTranscriptShadowForTest } from "@/lib/codingTranscriptImport";
import { listConversationTurns } from "@/lib/conversationHistory";
import { setHouseholdSettingValue } from "@/lib/settings";
import { resetDb } from "./reset-db";
import { dbPath } from "@/db";

const now = "2026-12-22T12:00:00.000Z";
function person(id: string) {
  db.insert(people).values({ id, displayName: id, role: "adult", avatarSeed: id, source: "local", createdAt: now, updatedAt: now, hlc: "1:0:test" }).run();
  return db.select().from(people).where(eq(people.id, id)).get()!;
}
function session(id: string, personId: string, deletedAt: string | null = null) {
  db.insert(codingSessions).values({ id, personId, title: id, repo: {}, environmentId: "local", mode: "ask", state: "idle", tier: "standard", network: { policy: "none", hosts: [] }, mounts: [], usage: { input_tokens: 0, output_tokens: 0 }, changes: { files: 0, additions: 0, deletions: 0 }, createdAt: now, lastActivityAt: now, provenance: "test", hlc: "1:0:test", updatedAt: now, deletedAt }).run();
}
function message(id: string, sid: string, pid: string, role: "user" | "agent", text: string) {
  appendCodingMessage({ sessionId: sid, personId: pid, role, parts: [{ type: "text", text }] });
}

beforeEach(() => { resetDb(); setCodeTranscriptShadowForTest(false); setHouseholdSettingValue("coding.enabled", true); setHouseholdSettingValue("coding.adults_by_default", true); });

describe("coding transcript import", () => {
  test("imports once, then only the new tail; rows are done and source messages remain untouched", () => {
    const actor = person("person-transcript-owner-aaaaaa"); session("transcript-session", actor.id);
    message("", "transcript-session", actor.id, "user", "first"); message("", "transcript-session", actor.id, "agent", "answer");
    const before = db.select().from(codingMessages).all().length;
    expect(importCodingTranscript(actor, "transcript-session")).toEqual({ imported: 1, updated: 0, skipped: 0 });
    expect(importCodingTranscript(actor, "transcript-session")).toEqual({ imported: 0, updated: 0, skipped: 1 });
    message("", "transcript-session", actor.id, "user", "second"); message("", "transcript-session", actor.id, "agent", "reply");
    expect(importCodingTranscript(actor, "transcript-session")).toEqual({ imported: 1, updated: 0, skipped: 1 });
    expect(db.select().from(conversationTurns).all().every((row) => row.judgeStatus === "done" && row.id.startsWith("coding:"))).toBe(true);
    expect(db.select().from(codingMessages).all()).toHaveLength(before + 2);
  });
  test("refuses another person's and deleted sessions", () => {
    const owner = person("person-transcript-owner-aaaaaab"), other = person("person-transcript-other-aaaaaa"); session("foreign", owner.id); session("deleted-transcript", owner.id, now);
    expect(importCodingTranscript(other, "foreign")).toEqual({ imported: 0, updated: 0, skipped: 0 });
    expect(importCodingTranscript(owner, "deleted-transcript")).toEqual({ imported: 0, updated: 0, skipped: 0 });
  });
  test("shadow false leaves history alone; true imports before listing in order", () => {
    const actor = person("person-transcriptshadowaaaaaa"); session("shadow-session", actor.id); message("", "shadow-session", actor.id, "user", "one"); message("", "shadow-session", actor.id, "agent", "first answer"); message("", "shadow-session", actor.id, "user", "two"); message("", "shadow-session", actor.id, "agent", "second answer");
    ensureWorkspaceConversation(actor, "shadow-session");
    const conv = db.select().from(conversations).where(eq(conversations.codingSessionId, "shadow-session")).get()!;
    expect(listConversationTurns(actor, conv.id)).toMatchObject({ ok: true, value: [] });
    expect(db.select().from(conversationTurns).all()).toHaveLength(0);
    setCodeTranscriptShadowForTest(true);
    const listed = listConversationTurns(actor, conv.id);
    expect(listed.ok && listed.value.map((row) => row.userText)).toEqual(["one", "two"]);
  });
  test("a non-adult owner's session is never copied, even when a workspace chat already exists (adult-only Code transcripts)", () => {
    for (const role of ["teen", "child"] as const) {
      const actor = person(`person-transcript-${role}-aaaaaaaa`); session(`${role}-session`, actor.id);
      db.update(people).set({ role }).where(eq(people.id, actor.id)).run();
      const minor = db.select().from(people).where(eq(people.id, actor.id)).get()!;
      message("", `${role}-session`, actor.id, "user", "q"); message("", `${role}-session`, actor.id, "agent", "a");
      db.insert(conversations).values({ id: `conv-${role}-aaaaaaaaaaaaaaaaaaaa`, personId: actor.id, surface: "chat", placement: "chat", mode: "chat", codingSessionId: `${role}-session`, title: "t", status: "open", source: "hub", hlc: "1:0:test", createdAt: now, updatedAt: now }).run();
      expect(importCodingTranscript(minor, `${role}-session`)).toEqual({ imported: 0, updated: 0, skipped: 0 });
    }
    expect(db.select().from(conversationTurns).all()).toHaveLength(0);
  });
  test("a temporary conversation never receives copied turns", () => {
    const actor = person("person-transcript-temporary-aaaa"); session("temporary-session", actor.id);
    message("", "temporary-session", actor.id, "user", "q"); message("", "temporary-session", actor.id, "agent", "a");
    ensureWorkspaceConversation(actor, "temporary-session");
    db.update(conversations).set({ mode: "temporary" }).where(eq(conversations.codingSessionId, "temporary-session")).run();
    expect(importCodingTranscript(actor, "temporary-session")).toEqual({ imported: 0, updated: 0, skipped: 0 });
    expect(db.select().from(conversationTurns).all()).toHaveLength(0);
  });
  test("an agent-only leading group maps to an imported turn", () => {
    const actor = person("person-transcript-leading-aaaaaa"); session("leading-session", actor.id);
    message("", "leading-session", actor.id, "agent", "welcome");
    message("", "leading-session", actor.id, "user", "question"); message("", "leading-session", actor.id, "agent", "answer");
    expect(importCodingTranscript(actor, "leading-session")).toEqual({ imported: 2, updated: 0, skipped: 0 });
  });
  test("updates an unfinished turn when later agent messages arrive, then stays unchanged", () => {
    const actor = person("person-transcript-growing-aaaaaa"); session("growing-session", actor.id);
    message("", "growing-session", actor.id, "user", "question");
    expect(importCodingTranscript(actor, "growing-session")).toMatchObject({ imported: 1, skipped: 0 });
    const first = db.select().from(conversationTurns).get()!;
    expect(first.replyText).toBe("");
    message("", "growing-session", actor.id, "agent", "Working on it.");
    message("", "growing-session", actor.id, "agent", "Done.");
    expect(importCodingTranscript(actor, "growing-session")).toMatchObject({ imported: 0, updated: 1, skipped: 0 });
    const completed = db.select().from(conversationTurns).get()!;
    expect(completed).toMatchObject({ id: first.id, userText: "question", replyText: "Working on it.\n\nDone." });
    expect(db.select().from(conversationTurns).all()).toHaveLength(1);
    expect(importCodingTranscript(actor, "growing-session")).toMatchObject({ imported: 0, updated: 0, skipped: 1 });
    expect(db.select().from(conversationTurns).get()!.hlc).toBe(completed.hlc);
  });
  test("does not modify a colliding turn outside the coding namespace", () => {
    const actor = person("person-transcript-collision-aaaaa"); session("collision-session", actor.id);
    message("", "collision-session", actor.id, "user", "question");
    message("", "collision-session", actor.id, "agent", "Transcript answer.");
    ensureWorkspaceConversation(actor, "collision-session");
    const conversation = db.select().from(conversations).where(eq(conversations.codingSessionId, "collision-session")).get()!;
    db.insert(conversationTurns).values({ id: "ordinary-turn-id", personId: actor.id, surface: "chat", conversationId: conversation.id, userText: "question", replyText: "Original answer.", answeredBy: null, source: "model", safetyFlagged: false, safetyAction: "allow", bare: false, minorSpeaker: false, createdAt: now, judgeStatus: "done", status: "done", hlc: "1:0:test" }).run();
    expect(importCodingTranscript(actor, "collision-session")).toMatchObject({ imported: 1, skipped: 0 });
    expect(db.select().from(conversationTurns).where(eq(conversationTurns.id, "ordinary-turn-id")).get()).toMatchObject({ replyText: "Original answer.", hlc: "1:0:test" });
  });
  test("counts script reports a mismatch before import and zero after import", async () => {
    const actor = person("person-transcript-counts-aaaaaa"); session("counts-session", actor.id);
    message("", "counts-session", actor.id, "agent", "welcome"); message("", "counts-session", actor.id, "user", "question"); message("", "counts-session", actor.id, "agent", "answer");
    const before = Bun.spawnSync(["bash", "../../scripts/code-transcript-counts.sh", dbPath], { cwd: import.meta.dir });
    expect(before.stdout.toString()).toContain("MISMATCHES: 1");
    importCodingTranscript(actor, "counts-session");
    const after = Bun.spawnSync(["bash", "../../scripts/code-transcript-counts.sh", dbPath], { cwd: import.meta.dir });
    expect(after.stdout.toString()).toContain("MISMATCHES: 0");
  });
});
