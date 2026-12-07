// MAIL-SEND-01b part 4: a mail read stamps the conversation it was read in, and
// those bits are what makes the next turn's draft ask instead of acting. The chat
// row is the only place they live, so every case here runs against a real one.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { sql } from "drizzle-orm";
import { db, sqlite } from "@/db";
import { createConversation } from "@/lib/conversationHistory";
import { createBenchPeople } from "../../../scripts/bench/conversationRunner";
import type { PersonRow } from "@/lib/memoryIngestion";
import { linkAccount } from "./store";
import { runMailTool } from "./mailTool";
import { MailError, type MailCreds, type MailRow, type MailSearch, type MailSession } from "./mailSession";
import { decideMailWrite } from "./mailSend";
import { getConversationTaint, stampAccountRead } from "./taintConversation";
import { resetDb } from "../../../tests/reset-db";

const CANARY = "canary-pw-4c8d10";
const ADULT = { id: "p-adult", role: "adult", band: "adult" as const };

// A distinct specifier loads a second copy of the module under test, holding
// none of the first copy's state: that is what "a restart" means here.
const restartedModulePath = "./taintConversation?restart=1";

// The shared schema lists neither table yet (the dispatcher generates those
// migrations), so guarantee both here, exactly as the neighbouring suites do.
db.run(sql`CREATE TABLE IF NOT EXISTS linked_accounts (
  id text primary key not null,
  person_id text not null references people(id),
  provider text not null,
  account text not null,
  label text,
  auth text not null,
  verbs text not null,
  granted_scopes text default '[]' not null,
  status text not null,
  expires_at text,
  last_checked_at text,
  secret_encrypted text not null,
  created_at text not null,
  revoked_at text,
  provenance text not null,
  hlc text not null,
  updated_at text not null
)`);
{
  const columns = new Set((sqlite.query("PRAGMA table_info(conversations)").all() as Array<{ name: string }>).map((c) => c.name));
  if (!columns.has("untrusted")) sqlite.exec("ALTER TABLE conversations ADD COLUMN untrusted integer NOT NULL DEFAULT 0");
  if (!columns.has("private")) sqlite.exec('ALTER TABLE conversations ADD COLUMN "private" integer NOT NULL DEFAULT 0');
}

let owner: PersonRow;

/** A real conversation row: the bits live on it, so a fake id proves nothing. */
function newChat(label: string): string {
  const created = createConversation(owner, { placement: "chat" });
  if (!created.ok) throw new Error(`could not open a chat for ${label}: ${created.error}`);
  return created.value.id;
}

/** One mailbox row, enough for a search to succeed and carry its taint. */
function fakeSession(over: { searchRows?: MailRow[]; throwOnSearch?: boolean } = {}): MailSession {
  const rows: MailRow[] = over.searchRows ?? [{ id: "srv-1", from: "sender@example.com", subject: "Topic 1", date: "2026-12-01", unread: true }];
  return {
    async search(_q: MailSearch) {
      if (over.throwOnSearch) throw new MailError("failed");
      return rows;
    },
    async read() {
      return { text: "A line from somebody else.", truncated: false };
    },
    async send() {
      return { messageId: "mid-1", sentCopy: "appended" as const };
    },
    async saveDraft() {
      return { draftId: "d-1" };
    },
    async deleteDraft() {},
    async close() {},
  };
}

beforeEach(() => {
  resetDb();
  owner = createBenchPeople().owner;
  linkAccount(owner.id, {
    provider: "imap.example.com", account: "marlow@example.com", label: "Mail", auth: "password",
    verbs: ["mail_read", "mail_send"], secret: CANARY, provenance: "Linked in Settings",
  });
});

afterEach(() => {
  resetDb();
});

describe("turn 1 reads, turn 2 drafts under the stamp", () => {
  test("a mail read stamps the chat, and the next turn's draft asks", async () => {
    const chatId = newChat("read-then-draft");
    // Turn 1: an ordinary search over the fake session, stamped onto this chat.
    const outcome = await runMailTool({ actor: owner, band: "adult", args: { action: "search" }, callId: "call-1", run: {}, deps: { openSession: (_c: MailCreds) => Promise.resolve(fakeSession()) } });
    expect(outcome.status).toBe("succeeded");
    stampAccountRead(chatId, outcome);
    // Turn 2: a fresh, empty context; only the row remembers the read.
    const taint = getConversationTaint(chatId);
    expect(taint).toEqual({ untrusted: true, private: true });
    expect(decideMailWrite({ action: "draft", actor: ADULT, context: [], conversationTaint: taint, mode: "do" }).decision).toBe("ask");
    expect(decideMailWrite({ action: "draft", actor: ADULT, context: [], conversationTaint: { untrusted: false, private: false }, mode: "do" }).decision).toBe("do");
    // A send off a flagged read crosses accounts whatever the tool read from.
    const send = decideMailWrite({ action: "send", actor: ADULT, context: [], conversationTaint: taint, mode: "do" });
    expect(send.crossAccount).toBe(true);
  });
});

describe("an outcome that read nothing stamps nothing", () => {
  test("a failed or no-data outcome leaves a new chat clean", async () => {
    const chatId = newChat("quiet");
    expect(getConversationTaint(chatId)).toEqual({ untrusted: false, private: false });
    stampAccountRead(chatId, {});
    stampAccountRead(chatId, { result: undefined });
    stampAccountRead(chatId, { result: { data: undefined } });
    stampAccountRead(chatId, { result: { data: null } });
    stampAccountRead(chatId, { result: { data: "text" } });
    stampAccountRead(chatId, { result: { data: { rows: [] } } });
    stampAccountRead(chatId, { result: { data: { taint: "yes" } } });
    expect(getConversationTaint(chatId)).toEqual({ untrusted: false, private: false });
    // A search whose server failed carries no data at all.
    const failed = await runMailTool({ actor: owner, band: "adult", args: { action: "search" }, callId: "call-2", run: {}, deps: { openSession: (_c: MailCreds) => Promise.resolve(fakeSession({ throwOnSearch: true })) } });
    stampAccountRead(chatId, failed);
    expect(getConversationTaint(chatId)).toEqual({ untrusted: false, private: false });
  });

  test("only the bits the read actually carried are stamped", () => {
    const chatId = newChat("half");
    stampAccountRead(chatId, { result: { data: { taint: { untrusted: true, private: false } } } });
    expect(getConversationTaint(chatId)).toEqual({ untrusted: true, private: false });
  });

  test("the bits survive a restart: a freshly loaded module reads them off the row", async () => {
    const chatId = newChat("restarted");
    stampAccountRead(chatId, { result: { data: { taint: { untrusted: true, private: true } } } });
    const fresh = (await import(restartedModulePath)) as typeof import("./taintConversation");
    expect(fresh.getConversationTaint(chatId)).toEqual({ untrusted: true, private: true });
  });
});

describe("the turn is wired", () => {
  test("the tool node stamps the read and the policy node plans the write", () => {
    const toolNodeSource = readFileSync(new URL("../turnMachine/nodes/tool.ts", import.meta.url), "utf8");
    const policyNodeSource = readFileSync(new URL("../turnMachine/nodes/policy.ts", import.meta.url), "utf8");
    expect(toolNodeSource).toContain("stampAccountRead(");
    expect(policyNodeSource).toContain("planMailWrite(");
  });
});
