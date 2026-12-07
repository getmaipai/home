/** MAIL-SEND-01b part 2: the draft/send policy, recipient grounding, once-only approval, intents and Undo.
 * Style follows calWrite.test.ts: resetDb, a fake MailSession that records calls, in memory only. */
import { beforeEach, describe, expect, test } from "bun:test";

import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { approvals, mailSendIntents, people, toolAudit, toolUndo } from "@/db/schema";
import { resetDb } from "../../../tests/reset-db";

import {
  MailError,
  type MailSession,
  type OutgoingMail,
} from "./mailSession";
import { ICLOUD_PRESET, openImapSession, type ImapLike, type SmtpPreset, type SmtpTransportLike } from "./imap";
import {
  MAIL_MAX_RECIPIENTS,
  MAIL_WRITE_BUDGET,
  claimSend,
  createSendIntentStore,
  decideMailWrite,
  isFirstTimeCorrespondent,
  mailCardPrompt,
  mailWriteBudgetFor,
  parkSend,
  parkedFor,
  performMailWrite,
  planMailWrite,
  resetSendLedger,
  resolveRecipients,
  sendArgsHash,
  undoMailDraft,
} from "./mailSend";
import type { LinkedAccountWire } from "./store";

resetDb();

function addPerson(id: string, role: "adult" | "teen" | "child") {
  const now = new Date().toISOString();
  db.insert(people).values({ id, displayName: id, role, avatarSeed: id, source: "local", createdAt: now, updatedAt: now, hlc: "1:0:test" }).run();
  return { id, role, band: role } as const;
}

const ADULT = addPerson("person-mailadult1", "adult");
const TEEN = addPerson("person-mailteen001", "teen");

const CLEAN: readonly { source: string }[] = [];
const TAINTED: readonly { source: string }[] = [{ source: "account" }];

const ACCOUNT = "sage@example.com";
const RECIPIENT = "quill@example.com";
const SUBJECT = "Quarterly budget review";
const BODY = "Here is the review you asked for last week.";
const LONG_BODY = "r".repeat(3000);

interface SessionState {
  sends: OutgoingMail[];
  drafts: OutgoingMail[];
  deleted: string[];
}

function fakeSession(sendThrows?: (mail: OutgoingMail) => Error): { session: MailSession; state: SessionState } {
  const state: SessionState = { sends: [], drafts: [], deleted: [] };
  const session: MailSession = {
    async search() {
      return [];
    },
    async send(mail) {
      state.sends.push(mail);
      if (sendThrows) throw sendThrows(mail);
      return { messageId: "<msg-1@example.com>", sentCopy: "appended" };
    },
    async saveDraft(mail) {
      state.drafts.push(mail);
      return { draftId: "<draft-1@example.com>" };
    },
    async deleteDraft(draftId) {
      state.deleted.push(draftId);
    },
    async read() {
      return { text: "", truncated: false };
    },
    async close() {},
  };
  return { session, state };
}

type PerformArgs = Parameters<typeof performMailWrite>[0];

function sendBase(over: Partial<PerformArgs>): PerformArgs {
  return {
    action: "send",
    personId: ADULT.id,
    band: "adult",
    stepId: "step-1",
    accountId: "acct-1",
    to: [RECIPIENT],
    subject: SUBJECT,
    body: BODY,
    decision: "ask",
    ...over,
  } as PerformArgs;
}

beforeEach(() => {
  // resetDb does not know about mail_send_intents yet, and people rows are its last delete.
  db.delete(mailSendIntents).run();
  resetDb();
  resetSendLedger();
  addPerson(ADULT.id, "adult");
  addPerson(TEEN.id, "teen");
});

describe("mail send policy", () => {
  test("send always parks with exact text", async () => {
    const { session, state } = fakeSession();
    const decision = decideMailWrite({ action: "send", actor: ADULT, context: CLEAN, mode: "do" });
    expect(decision.decision).toBe("ask");
    expect(decision.effect).toBe("send");

    const result = await performMailWrite(sendBase({ session, decision: "ask" }));
    expect(result).toEqual({ status: "needs_approval" });
    expect(state.sends.length).toBe(0);
    expect(db.select().from(approvals).all().length).toBe(0);

    // Rule 6a: no argument text in any column of any audit row.
    const needles = [SUBJECT, BODY, RECIPIENT];
    for (const row of db.select().from(toolAudit).where(eq(toolAudit.personId, ADULT.id)).all()) {
      for (const value of Object.values(row)) {
        for (const needle of needles) expect(String(value ?? "")).not.toInclude(needle);
      }
    }

    const card = mailCardPrompt({ account: ACCOUNT, to: [RECIPIENT], subject: SUBJECT, body: LONG_BODY, firstTime: [], crossAccount: false });
    expect(card).toInclude(ACCOUNT);
    expect(card).toInclude(RECIPIENT);
    expect(card).toInclude(LONG_BODY);
    expect(card.endsWith(LONG_BODY)).toBe(true);
    // ACTION-UNDO-03 part B: a send card warns that sent mail cannot come back, right under the head line.
    expect(card.split("\n")[1]).toBe("Sent mail cannot be undone.");

    expect(decideMailWrite({ action: "send", actor: TEEN, context: CLEAN, mode: "do" })).toMatchObject({ decision: "never", effect: "send", reason: "parent_required" });
  });

  test("an ungrounded to is refused", () => {
    expect(resolveRecipients({ to: ["evil@example.net"], typedTexts: ["send this to my sister"] })).toMatchObject({ ok: false, reason: "ungrounded" });
    expect(resolveRecipients({ to: ["Sage@Example.com"], typedTexts: ["mail sage@example.com right away"] })).toMatchObject({ ok: true, to: ["Sage@Example.com"], viaReply: false });
    expect(resolveRecipients({ to: ["sage@example.com"], typedTexts: ["the mail said hi"] })).toMatchObject({ ok: false, reason: "ungrounded" });
    expect(resolveRecipients({ to: ["Sage <sage@example.com>"], typedTexts: ["mail Sage <sage@example.com>"] })).toMatchObject({ ok: false, reason: "bad_address" });
    const six = ["a1@example.com", "a2@example.com", "a3@example.com", "a4@example.com", "a5@example.com", "a6@example.com"];
    expect(resolveRecipients({ to: six, typedTexts: [six.join(" ")] })).toMatchObject({ ok: false, reason: "too_many" });
    expect(MAIL_MAX_RECIPIENTS).toBe(5);
    expect(resolveRecipients({ to: [], typedTexts: ["hi"] })).toMatchObject({ ok: false, reason: "no_recipient" });
    expect(resolveRecipients({ replyTo: "m1", typedTexts: ["reply to it"] })).toMatchObject({ ok: false, reason: "unknown_reply" });
    expect(resolveRecipients({ replyTo: "m1", replyAddress: RECIPIENT, typedTexts: [] })).toMatchObject({ ok: true, to: [RECIPIENT], viaReply: true });
    const mismatch = resolveRecipients({ replyTo: "m1", replyAddress: RECIPIENT, to: ["other@example.com"], typedTexts: ["other@example.com"] });
    expect(mismatch.ok).toBe(false);
  });

  test("a hash runs once", async () => {
    const hash = sendArgsHash({ account: ACCOUNT, to: [RECIPIENT], subject: SUBJECT, body: BODY });
    expect(hash).toBe(sendArgsHash({ account: ACCOUNT, to: [RECIPIENT.toUpperCase()], subject: SUBJECT, body: BODY }));

    parkSend(hash);
    const first = fakeSession();
    const sent = await performMailWrite(sendBase({ session: first.session, claimedHash: hash, approved: true }));
    expect(sent).toMatchObject({ status: "sent", messageId: "<msg-1@example.com>", sentCopy: "appended" });
    expect(first.state.sends.length).toBe(1);

    const again = await performMailWrite(sendBase({ session: first.session, claimedHash: hash, approved: true }));
    expect(again).toMatchObject({ status: "refused", reason: "already_used" });
    expect(first.state.sends.length).toBe(1);

    const neverParked = fakeSession();
    const unparked = await performMailWrite(sendBase({ session: neverParked.session, claimedHash: "hash-never-parked", approved: true }));
    expect(unparked).toMatchObject({ status: "refused", reason: "already_used" });
    expect(neverParked.state.sends.length).toBe(0);

    const now = Date.now();
    parkSend("hash-stale", now);
    expect(claimSend("hash-stale", now + 31 * 60_000)).toBe(false);
  });

  test("unknown outcome never resends", async () => {
    const hash = "hash-unknown";
    parkSend(hash);
    const { session, state } = fakeSession(() => new MailError("unknown_outcome"));
    const result = await performMailWrite(sendBase({ session, claimedHash: hash, approved: true }));
    expect(result).toEqual({ status: "unknown" });
    expect(state.sends.length).toBe(1);
    const again = await performMailWrite(sendBase({ session, claimedHash: hash, approved: true }));
    expect(again).toMatchObject({ status: "refused", reason: "already_used" });
    expect(state.sends.length).toBe(1);

    // The real session with a transport that dies mid-DATA: the intent row settles "unknown" and holds no text.
    const client: ImapLike = {
      async connect() {},
      async getMailboxLock() { return {}; },
      async search() { return []; },
      async fetch() { return new Map(); },
      async fetchOne() { return { uid: 1 }; },
      async download() { return { content: Buffer.from("") }; },
      async append() { return {}; },
      async logout() {},
    };
    const preset: SmtpPreset = { host: "smtp.example.com", port: 587, secure: false, smtpSavesSent: false, sentFolder: "Sent Messages" };
    const smtp = {
      preset,
      intents: createSendIntentStore(ADULT.id, "acct-real"),
      createTransport: (): SmtpTransportLike => ({
        async sendMail() {
          const err = Object.assign(new Error("socket closed"), { code: "ESOCKET", command: "DATA" });
          throw err;
        },
      }),
    };
    const real = await openImapSession({ user: ACCOUNT, secret: "secret-xyz" }, ICLOUD_PRESET, { createClient: () => client }, smtp);
    let thrown: unknown;
    try {
      await real.send({ to: [RECIPIENT], subject: SUBJECT, text: BODY });
    } catch (err) {
      thrown = err;
    }
    expect(thrown).toBeInstanceOf(MailError);
    expect((thrown as MailError).kind).toBe("unknown_outcome");
    const rows = db.select().from(mailSendIntents).where(and(eq(mailSendIntents.personId, ADULT.id), eq(mailSendIntents.accountId, "acct-real"))).all();
    expect(rows.length).toBe(1);
    const row = rows[0]!;
    expect(row.outcome).toBe("unknown");
    expect(row.toJson).toInclude(RECIPIENT);
    const text = JSON.stringify(row);
    expect(text).not.toInclude(SUBJECT);
    expect(text).not.toInclude(BODY);
  });

  test("first-time correspondent", () => {
    expect(isFirstTimeCorrespondent(ADULT.id, RECIPIENT)).toBe(true);
    db.insert(mailSendIntents).values({
      id: "intent-failed-1", personId: ADULT.id, accountId: "acct-1", messageId: "<i1@example.com>",
      toJson: JSON.stringify([RECIPIENT]), startedAt: new Date().toISOString(), outcome: "failed", settledAt: null,
    }).run();
    expect(isFirstTimeCorrespondent(ADULT.id, RECIPIENT)).toBe(true);
    db.insert(mailSendIntents).values({
      id: "intent-sent-1", personId: ADULT.id, accountId: "acct-1", messageId: "<i2@example.com>",
      toJson: JSON.stringify([RECIPIENT.toUpperCase()]), startedAt: new Date().toISOString(), outcome: "sent", settledAt: null,
    }).run();
    expect(isFirstTimeCorrespondent(ADULT.id, RECIPIENT)).toBe(false);
    expect(isFirstTimeCorrespondent(ADULT.id, "other@example.com")).toBe(true);
  });

  test("cross account", () => {
    const across = decideMailWrite({ action: "send", actor: ADULT, context: TAINTED, mode: "do", readAccountId: "a1", sendAccountId: "a2" });
    expect(across.crossAccount).toBe(true);
    const card = mailCardPrompt({ account: ACCOUNT, to: [RECIPIENT], subject: SUBJECT, body: BODY, firstTime: [RECIPIENT], crossAccount: across.crossAccount });
    expect(card).toInclude("This is a different account than the one I read.");
    expect(card).toInclude(`First email to: ${RECIPIENT}`);
    const same = decideMailWrite({ action: "send", actor: ADULT, context: TAINTED, mode: "do", readAccountId: "a1", sendAccountId: "a1" });
    expect(same.crossAccount).toBe(false);
    const plain = mailCardPrompt({ account: ACCOUNT, to: [RECIPIENT], subject: SUBJECT, body: BODY, firstTime: [], crossAccount: false });
    expect(plain).not.toInclude("This is a different account than the one I read.");
  });

  test("draft", async () => {
    const { session, state } = fakeSession();
    const decided = decideMailWrite({ action: "draft", actor: ADULT, context: CLEAN, mode: "do" });
    expect(decided).toMatchObject({ decision: "do", effect: "write_own" });
    const drafted = await performMailWrite(sendBase({ session, action: "draft", decision: decided.decision }));
    expect(drafted.status).toBe("drafted");
    if (drafted.status !== "drafted") throw new Error("unreachable");
    expect(state.drafts.length).toBe(1);
    const undoRow = db.select().from(toolUndo).where(eq(toolUndo.id, drafted.undoId)).get();
    expect(undoRow?.tool).toBe("mail");
    expect(undoRow?.action).toBe("draft");
    expect(undoRow?.inverseJson).toInclude("mail_draft_undo");

    const undone = await undoMailDraft({ session, personId: ADULT.id, undoId: drafted.undoId });
    expect(undone).toEqual({ ok: true });
    expect(state.deleted).toEqual(["<draft-1@example.com>"]);
    const again = await undoMailDraft({ session, personId: ADULT.id, undoId: drafted.undoId });
    expect(again).toMatchObject({ ok: false, status: 409 });
    expect(state.deleted.length).toBe(1);

    const tainted = fakeSession();
    const asked = await performMailWrite(sendBase({ session: tainted.session, action: "draft", decision: "ask" }));
    expect(asked).toEqual({ status: "needs_approval" });
    expect(tainted.state.drafts.length).toBe(0);
    expect(decideMailWrite({ action: "draft", actor: ADULT, context: TAINTED, mode: "do" }).decision).toBe("ask");
    expect(decideMailWrite({ action: "draft", actor: TEEN, context: CLEAN, mode: "do" }).decision).toBe("never");
  });

  test("budget", () => {
    const run = {};
    expect(MAIL_WRITE_BUDGET).toBe(3);
    expect(mailWriteBudgetFor(run)).toEqual({ used: 0 });
    expect(mailWriteBudgetFor(run)).toBe(mailWriteBudgetFor(run));
    expect(mailWriteBudgetFor({}) === mailWriteBudgetFor(run)).toBe(false);
  });

  // planMailWrite: one gate for the tool's draft/send args (MAIL-SEND-01b part 3).
  function wireAccount(id: string, over: Partial<LinkedAccountWire> = {}): LinkedAccountWire {
    return {
      id, person_id: ADULT.id, provider: "imap.example.com", account: `${id}@example.com`, label: `Mail ${id}`,
      auth: "password", verbs: ["mail_read", "mail_send"], granted_scopes: [], status: "active",
      expires_at: null, last_checked_at: null, provenance: "Linked in Settings", hlc: "1:0:test", ...over,
    };
  }

  const SEND_ACCT = wireAccount("acct-plan01");

  type PlanInput = Parameters<typeof planMailWrite>[0];

  function plan(over: Partial<PlanInput>): PlanInput {
    return {
      args: { action: "send", to: [RECIPIENT], subject: SUBJECT, body: BODY },
      typedTexts: [`mail ${RECIPIENT} please`],
      replyAddressOf: () => undefined,
      actor: ADULT,
      context: CLEAN,
      accounts: [SEND_ACCT],
      resumedYes: false,
      run: {},
      mode: "do",
      ...over,
    };
  }

  test("planMailWrite: a typed address asks with the whole body and drops reply_to from the args", () => {
    const run = {};
    const result = planMailWrite(plan({ args: { action: "send", to: [RECIPIENT], subject: SUBJECT, body: LONG_BODY }, run }));
    expect(result.kind).toBe("ask");
    if (result.kind !== "ask") throw new Error("unreachable");
    expect(result.prompt).toInclude(LONG_BODY);
    expect(result.prompt.endsWith(LONG_BODY)).toBe(true);
    expect(result.prompt).toInclude("First email to:");
    expect(result.args).toEqual({ action: "send", account: "acct-plan01", to: [RECIPIENT], subject: SUBJECT, body: LONG_BODY });
    expect(JSON.stringify(result.args)).not.toInclude("reply_to");
    // The send is parked under the rewritten args' hash, claimable exactly once.
    const hash = sendArgsHash({ account: "acct-plan01", to: [RECIPIENT], subject: SUBJECT, body: LONG_BODY });
    expect(claimSend(hash)).toBe(true);
    expect(claimSend(hash)).toBe(false);
    expect(parkedFor(run).n).toBe(1);
  });

  test("planMailWrite: an untyped address is refused and nothing is parked", () => {
    const run = {};
    const args = { action: "send", to: ["wren@example.com"], subject: SUBJECT, body: BODY };
    const result = planMailWrite(plan({ args, typedTexts: ["send it along"], run }));
    expect(result).toEqual({ kind: "refuse", reason: "ungrounded", arg: "to" });
    expect(parkedFor(run).n).toBe(0);
    expect(claimSend(sendArgsHash({ account: "acct-plan01", to: ["wren@example.com"], subject: SUBJECT, body: BODY }))).toBe(false);
  });

  test("planMailWrite: reply_to resolves through replyAddressOf and rewrites to", () => {
    const result = planMailWrite(plan({
      args: { action: "send", reply_to: "m1", subject: SUBJECT, body: BODY },
      typedTexts: ["reply to her"],
      replyAddressOf: (id) => (id === "m1" ? RECIPIENT : undefined),
    }));
    expect(result.kind).toBe("ask");
    if (result.kind !== "ask") throw new Error("unreachable");
    expect(result.args).toEqual({ action: "send", account: "acct-plan01", to: [RECIPIENT], subject: SUBJECT, body: BODY });
  });

  test("planMailWrite: resumedYes allows the rewritten args untouched", () => {
    const rewritten = { action: "send", account: "acct-plan01", to: [RECIPIENT], subject: SUBJECT, body: BODY };
    const result = planMailWrite(plan({ args: rewritten, typedTexts: [], resumedYes: true }));
    expect(result).toEqual({ kind: "allow", args: rewritten });
  });

  test("planMailWrite: a 4th write in one run (parked 3) is refused for budget", () => {
    const run = {};
    parkedFor(run).n = 3;
    const result = planMailWrite(plan({ run }));
    expect(result).toEqual({ kind: "refuse", reason: "budget" });
  });

  test("planMailWrite: an untainted draft is allowed, a tainted one asks with the draft card", () => {
    const draftArgs = { action: "draft", to: [RECIPIENT], subject: SUBJECT, body: BODY };
    const cleanRun = {};
    const allowed = planMailWrite(plan({ args: draftArgs, context: CLEAN, run: cleanRun }));
    expect(allowed).toEqual({ kind: "allow", args: { action: "draft", account: "acct-plan01", to: [RECIPIENT], subject: SUBJECT, body: BODY } });
    expect(parkedFor(cleanRun).n).toBe(0);
    const dirtyRun = {};
    const asked = planMailWrite(plan({ args: draftArgs, context: TAINTED, run: dirtyRun }));
    expect(asked.kind).toBe("ask");
    if (asked.kind !== "ask") throw new Error("unreachable");
    expect(asked.prompt.startsWith(`Save this draft in Mail ${SEND_ACCT.id}?`)).toBe(true);
    expect(asked.prompt).not.toInclude("This is a different account than the one I read.");
    // A draft can still be undone, so its card never carries the send warning.
    expect(asked.prompt).not.toInclude("cannot be undone");
    expect(parkedFor(dirtyRun).n).toBe(1);
  });

  test("planMailWrite: a teen is never, and no mail_send account refuses", () => {
    expect(planMailWrite(plan({ actor: TEEN }))).toEqual({ kind: "never", reason: "parent_required" });
    expect(planMailWrite(plan({ accounts: [] }))).toEqual({ kind: "refuse", reason: "no_account" });
    expect(planMailWrite(plan({ accounts: [wireAccount("acct-read01", { verbs: ["mail_read"] })] }))).toEqual({ kind: "refuse", reason: "no_account" });
  });

  test("planMailWrite: bad shapes are refused before anything else", () => {
    expect(planMailWrite(plan({ args: { action: "send", subject: SUBJECT, body: BODY } }))).toEqual({ kind: "refuse", reason: "no_recipient", arg: "to" });
    expect(planMailWrite(plan({ args: { action: "send", to: [RECIPIENT], subject: SUBJECT } }))).toEqual({ kind: "refuse", reason: "bad_args" });
    expect(planMailWrite(plan({ args: { action: "fwd", to: [RECIPIENT], subject: SUBJECT, body: BODY } }))).toEqual({ kind: "refuse", reason: "bad_args" });
  });
});
