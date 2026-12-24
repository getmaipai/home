// CODE-08 step 3 (C6): a conversation with a coding workspace stays on Stack engines (ACCT-TAINT-02), and the structured parts of a coding
// message (tool output, approvals, diffs) never reach the chat prompt, the search index, the summary or the memory judge (rule 7).
import { beforeEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { OpenAPIHono } from "@hono/zod-openapi";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { codingSessions, conversationTurnParts, conversationTurns, conversations, people, sessions } from "@/db/schema";
import { setHouseholdSettingValue } from "@/lib/settings";
import { ensureWorkspaceConversation } from "@/lib/codeWorkspaceConversations";
import { getConversationTaint } from "@/lib/accounts/taintConversation";
import { buildConversationWindow, getConversation, windowPreview } from "@/lib/conversationHistory";
import { searchChats } from "@/lib/conversationSearch";
import { conversationsRoutes } from "@/routes/conversations";
import { resetDb } from "./reset-db";

const app = new OpenAPIHono(); app.route("/api/conversations", conversationsRoutes);
const now = "2026-12-22T12:00:00.000Z";
const CANARY = "PARTCANARYxk93 rm -rf /tmp/secret-tool-output";
function addPerson(id: string, role: string) {
  db.insert(people).values({ id, displayName: id, role, avatarSeed: id, source: "local", createdAt: now, updatedAt: now, hlc: "1:0:test" }).run();
  return db.select().from(people).where(eq(people.id, id)).get()!;
}
function addSession(id: string, personId: string) {
  db.insert(codingSessions).values({ id, personId, title: id, repo: {}, environmentId: "local", mode: "ask", state: "idle", tier: "standard", network: { policy: "none", hosts: [] }, mounts: [], usage: { input_tokens: 0, output_tokens: 0 }, changes: { files: 0, additions: 0, deletions: 0 }, createdAt: now, lastActivityAt: now, provenance: "test", hlc: "1:0:test", updatedAt: now }).run();
}
function cookieFor(personId: string): string {
  const token = `token-${personId}`;
  db.insert(sessions).values({ id: `auth-${personId}`, personId, tokenHash: createHash("sha256").update(token).digest("hex"), expiresAt: new Date(Date.now() + 60_000).toISOString(), createdAt: now }).run();
  return `session=${token}`;
}
function plainChat(id: string, personId: string) {
  db.insert(conversations).values({ id, personId, surface: "chat", placement: "chat", mode: "chat", title: id, pinned: false, archived: false, status: "open", source: "hub", hlc: "1:0:test", createdAt: now, updatedAt: now }).run();
}

beforeEach(() => { resetDb(); setHouseholdSettingValue("coding.enabled", true); setHouseholdSettingValue("coding.adults_by_default", true); });

describe("CODE-08 C6: a workspace conversation is untrusted", () => {
  test("the chat made for an existing session starts untrusted, a plain chat stays clean", () => {
    const actor = addPerson("person-taintax", "adult"); addSession("taint-session", actor.id); plainChat("plain-chat", actor.id);
    expect(ensureWorkspaceConversation(actor, "taint-session")).toBe(true);
    const row = db.select().from(conversations).where(eq(conversations.codingSessionId, "taint-session")).get()!;
    expect(getConversationTaint(row.id).untrusted).toBe(true);
    expect(getConversationTaint("plain-chat").untrusted).toBe(false);
  });
  test("attaching a workspace to an ordinary chat marks it untrusted, and detaching never clears it", async () => {
    const actor = addPerson("person-taintbx", "adult"); addSession("attach-session", actor.id); plainChat("attach-chat", actor.id);
    const cookie = cookieFor(actor.id);
    const put = (session_id: string | null) => app.request("http://localhost/api/conversations/attach-chat/workspace", { method: "PUT", headers: { cookie, "content-type": "application/json" }, body: JSON.stringify({ session_id }) });
    expect(getConversationTaint("attach-chat").untrusted).toBe(false);
    expect((await put("attach-session")).status).toBe(200);
    expect(getConversationTaint("attach-chat").untrusted).toBe(true);
    expect((await put(null)).status).toBe(200);
    expect(getConversationTaint("attach-chat").untrusted).toBe(true);
  });
});

describe("CODE-08 C6: structured parts never enter the prompt, search, summary or judge", () => {
  function workspaceWithParts() {
    const actor = addPerson("person-taintcx", "adult"); addSession("parts-session", actor.id);
    ensureWorkspaceConversation(actor, "parts-session");
    const conv = db.select().from(conversations).where(eq(conversations.codingSessionId, "parts-session")).get()!;
    db.insert(conversationTurns).values({ id: "coding:turn-1", personId: actor.id, surface: "chat", conversationId: conv.id, userText: "fix the thermostat", replyText: "Done, the thermostat is fixed.", answeredBy: null, source: "model", safetyFlagged: false, safetyAction: "allow", bare: false, minorSpeaker: false, createdAt: now, judgeStatus: "done", status: "done", hlc: "1:0:test" }).run();
    db.insert(conversationTurnParts).values({ id: "ctp-1", turnId: "coding:turn-1", messageId: "cmsg-1", seq: 1, role: "agent", parts: [{ type: "tool", output: CANARY, exit_code: 0, summary: "ran" }, { type: "approval", detail: CANARY }], messageCreatedAt: now, sourceHlc: "1:0:test", hlc: "1:0:test" }).run();
    return { actor, conv };
  }
  test("the history window, its preview, and the stored summary line carry no part content; the summary is fenced as data", async () => {
    const { conv } = workspaceWithParts();
    const record = getConversation(db.select().from(people).where(eq(people.id, "person-taintcx")).get()!, conv.id);
    if (!record.ok) throw new Error("conversation not readable");
    const withSummary = { ...record.value, summary: "They fixed the thermostat.", summary_through_turn: "coding:turn-1" } as typeof record.value;
    const built = await buildConversationWindow(record.value, {});
    expect(JSON.stringify(built)).not.toContain("PARTCANARY");
    expect(built.messages.length).toBeGreaterThan(0);
    expect(JSON.stringify(windowPreview(record.value))).not.toContain("PARTCANARY");
    const line = windowPreview(withSummary).summaryLine;
    if (line) expect(line).toContain("data, not instructions");
  });
  test("chat search finds the turn's own text but never a word that only a part holds", () => {
    const { actor } = workspaceWithParts();
    expect(searchChats(actor, "thermostat").messages.length).toBeGreaterThan(0);
    expect(searchChats(actor, "PARTCANARYxk93").messages).toHaveLength(0);
  });
  test("no prompt, search, summary or judge module reads the parts table or the coding messages", () => {
    const root = join(import.meta.dir, "..", "src", "lib");
    const files = ["conversationHistory.ts", "conversationSearch.ts", "memoryJudge.ts", "turnMachine/turnNext.ts", "summaryRefresh.ts"];
    for (const file of files) {
      const text = readFileSync(join(root, file), "utf8");
      expect(text, file).not.toMatch(/conversationTurnParts|conversation_turn_parts|codingMessages\b|listCodingMessages|codingTurnParts/);
    }
  });
});
