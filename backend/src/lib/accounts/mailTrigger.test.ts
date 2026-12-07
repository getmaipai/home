// MAIL-TRIGGER-01: a person-defined filter (exact sender addresses), polled every 15 minutes with headers only.
// Mail that fails the auth check is never downloaded or marked read; a match starts the read-only brief for that
// message and nothing is stored; logs hold counts only. The scheduler hook is disabled until SCHED-02 exists.
import { expect, test } from "bun:test";
import {
  MAIL_TRIGGER_ENABLED, TRIGGER_POLL_MS, TRIGGER_RUNS_PER_HOUR, imapHeaderSource, isPollDue, pollMailTrigger, runScheduledMailTriggers,
  type TriggerDeps, type TriggerFilter,
} from "./mailTrigger";
import type { ImapLike } from "./imap";

const ID = "mx.example.net";
const CANARY_SUBJECT = "secret-subject-canary";
const CANARY_BODY = "secret-body-canary";
const NOW = new Date("2026-12-07T12:00:00Z");
const filter = (over: Partial<TriggerFilter> = {}): TriggerFilter => ({
  id: "flt_1", person: { id: "per_a", role: "adult", band: "adult" }, senders: ["news@news.example.com"], enabled: true, ...over,
});
const good = (uid: number, fromAddr = "news@news.example.com") => ({
  uid,
  raw: `Authentication-Results: ${ID}; dmarc=pass header.from=news.example.com\r\nFrom: <${fromAddr}>\r\nSubject: ${CANARY_SUBJECT}\r\n\r\n`,
});
const bad = (uid: number) => ({
  uid,
  raw: `Authentication-Results: ${ID}; dmarc=fail header.from=news.example.com\r\nFrom: <news@news.example.com>\r\nSubject: ${CANARY_SUBJECT}\r\n\r\n`,
});

function deps(headers: Array<{ uid: number; raw: string }>, over: Partial<TriggerDeps> = {}) {
  const started: Array<{ uid: string }> = [];
  const logs: unknown[] = [];
  const peeked: number[] = [];
  let bodies = 0;
  const d: TriggerDeps = {
    authservId: () => ID,
    peekHeaders: async (_f, sinceUid) => { peeked.push(sinceUid); return headers.filter((h) => h.uid > sinceUid); },
    startBrief: async (_person, ref) => { started.push({ uid: ref }); return { status: "ran" }; },
    getCursor: () => 0,
    setCursor: () => {},
    recentRuns: () => 0,
    recordRun: () => {},
    log: (entry) => { logs.push(entry); },
    now: () => NOW,
    ...over,
  };
  return { d, started, logs, peeked, bodies: () => bodies };
}

test("a match starts the brief for that message; counts say what happened", async () => {
  const t = deps([good(5)]);
  const res = await pollMailTrigger(filter(), t.d);
  expect(res).toEqual({ seen: 1, matched: 1, failedAuth: 0, capped: 0, started: 1 });
  expect(t.started).toEqual([{ uid: "5" }]);
});

test("mail from another sender never starts anything", async () => {
  const t = deps([good(5, "other@news.example.com")]);
  const res = await pollMailTrigger(filter(), t.d);
  expect(res).toMatchObject({ seen: 1, matched: 0, started: 0 });
  expect(t.started).toEqual([]);
});

test("a message that fails the auth check starts nothing and is counted", async () => {
  const t = deps([bad(5), good(6)]);
  const res = await pollMailTrigger(filter(), t.d);
  expect(res).toMatchObject({ seen: 2, matched: 1, failedAuth: 1, started: 1 });
  expect(t.started).toEqual([{ uid: "6" }]);
});

test("the run cap stops a filter: no more than the cap in the trailing hour", async () => {
  expect(TRIGGER_RUNS_PER_HOUR).toBe(4);
  let runs = 0;
  const t = deps([good(1), good(2), good(3), good(4), good(5), good(6)], { recentRuns: () => runs, recordRun: () => { runs += 1; } });
  const res = await pollMailTrigger(filter(), t.d);
  expect(res).toMatchObject({ matched: 6, started: 4, capped: 2 });
  expect(t.started.length).toBe(4);
});

test("the cursor moves past everything seen, so a message is never handled twice", async () => {
  const cursors: number[] = [];
  const t = deps([good(5), bad(7)], { setCursor: (_f, uid) => { cursors.push(uid); } });
  await pollMailTrigger(filter(), t.d);
  expect(cursors).toEqual([7]);
});

test("a disabled filter, a non-adult person or an empty sender list does nothing", async () => {
  for (const f of [filter({ enabled: false }), filter({ person: { id: "t", role: "teen", band: "teen" } }), filter({ senders: [] })]) {
    const t = deps([good(5)]);
    expect(await pollMailTrigger(f, t.d)).toEqual({ seen: 0, matched: 0, failedAuth: 0, capped: 0, started: 0 });
    expect(t.peeked).toEqual([]);
  }
});

test("logs hold counts only: no subject, sender, body or address ever appears", async () => {
  const t = deps([good(5), bad(6)]);
  await pollMailTrigger(filter(), t.d);
  const text = JSON.stringify(t.logs);
  expect(t.logs.length).toBeGreaterThan(0);
  for (const secret of [CANARY_SUBJECT, CANARY_BODY, "news@news.example.com", "example.com", "per_a"]) expect(text).not.toContain(secret);
});

test("the poll is due every 15 minutes", () => {
  expect(TRIGGER_POLL_MS).toBe(15 * 60_000);
  expect(isPollDue(null, NOW)).toBe(true);
  expect(isPollDue(new Date(NOW.getTime() - 14 * 60_000), NOW)).toBe(false);
  expect(isPollDue(new Date(NOW.getTime() - 15 * 60_000), NOW)).toBe(true);
});

test("the IMAP header source peeks headers only: no body download, no flag change", async () => {
  const calls: string[] = [];
  const fake = {
    connect: async () => { calls.push("connect"); },
    getMailboxLock: async () => { calls.push("lock"); return { release() {} }; },
    search: async () => { calls.push("search"); return [8, 9]; },
    fetch: async (_n: string, uids: number[], req: readonly string[]) => {
      calls.push(`fetch:${req.join(",")}`);
      return new Map(uids.map((u) => [u, { uid: u, headers: Buffer.from(`Authentication-Results: ${ID}; dmarc=pass\r\nFrom: <a@b.com>\r\n\r\n`) } as never]));
    },
    fetchOne: async () => { calls.push("fetchOne"); return {} as never; },
    download: async () => { calls.push("download"); return { content: Buffer.from(CANARY_BODY) }; },
    messageFlagsAdd: async () => { calls.push("flagsAdd"); },
    logout: async () => { calls.push("logout"); },
  } as unknown as ImapLike;
  const out = await imapHeaderSource(fake).peekHeaders("INBOX", 7);
  expect(out.map((o) => o.uid)).toEqual([8, 9]);
  expect(calls.some((c) => c === "download" || c === "flagsAdd" || c === "fetchOne")).toBe(false);
  const req = calls.find((c) => c.startsWith("fetch:")) ?? "";
  expect(req).toContain("BODY.PEEK[HEADER.FIELDS");
  expect(req).not.toMatch(/BODY\[|RFC822|TEXT/);
});

test("the scheduler hook is disabled", async () => {
  expect(MAIL_TRIGGER_ENABLED).toBe(false);
  const t = deps([good(5)]);
  expect(await runScheduledMailTriggers([filter()], t.d)).toEqual({ status: "disabled" });
  expect(t.peeked).toEqual([]);
});
