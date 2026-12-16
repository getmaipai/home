// W3-B2 part A: reply alerts for one mail account. Headers only, counts only, and one alert per run however many
// replies arrived. Nothing here stores mail content; the cursor is the only thing kept between runs.
import { expect, test } from "bun:test";
import { checkReplies, mutedSenderSet, type ReplyAlertDeps } from "@/lib/accounts/replyAlerts";

const ID = "mx.example.net";
const SENT_ID = "<sent-1@example.com>";

const reply = (uid: number) => ({
  uid,
  raw: `From: Sage Marlow <nova@news.example.com>\r\nSubject: re: hello\r\nIn-Reply-To: ${SENT_ID}\r\nMessage-ID: <r-${uid}@example.com>\r\nAuthentication-Results: ${ID}; dmarc=pass header.from=news.example.com\r\n\r\n`,
});

const plainMail = (uid: number) => ({
  uid,
  raw: `From: Nova <nova@other.example.com>\r\nSubject: hello\r\nMessage-ID: <m-${uid}@example.com>\r\nAuthentication-Results: ${ID}; dmarc=pass header.from=other.example.com\r\n\r\n`,
});

const badAuth = (uid: number) => ({
  uid,
  raw: `From: Sage Marlow <nova@news.example.com>\r\nSubject: re: hello\r\nIn-Reply-To: ${SENT_ID}\r\nMessage-ID: <r-${uid}@example.com>\r\nAuthentication-Results: ${ID}; dmarc=fail header.from=news.example.com\r\n\r\n`,
});

type DepsFixture = Partial<ReplyAlertDeps> & { peek?: Array<{ uid: number; raw: string }>; cursor?: number | null };

function deps(over: DepsFixture = {}) {
  const { cursor: initial, ...rest } = over;
  let cursor: number | null = initial === undefined ? null : initial;
  let notifies = 0;
  const peeked: number[] = [];
  const d: ReplyAlertDeps = {
    authservId: ID,
    getCursor: () => cursor,
    setCursor: (uid) => { cursor = uid; },
    latestUid: async () => 40,
    sentIds: async () => new Set([SENT_ID]),
    peekHeaders: async (sinceUid) => { peeked.push(sinceUid); return (over.peek ?? []).filter((m) => m.uid > sinceUid); },
    notify: async () => { notifies += 1; },
    ...rest,
  };
  return { d, cursor: () => cursor, notifies: () => notifies, peeked };
}

test("the first run sets the cursor to the newest uid and alerts nothing", async () => {
  const t = deps({ peek: [reply(5), reply(6)] });
  const res = await checkReplies(t.d);
  expect(res).toEqual({ seen: 0, replies: 0, failedAuth: 0 });
  expect(t.notifies()).toBe(0);
  expect(t.cursor()).toBe(40);
  expect(t.peeked).toEqual([]);
});

test("one reply above the cursor alerts once and moves the cursor", async () => {
  const t = deps({ cursor: 4, peek: [reply(5)] });
  const res = await checkReplies(t.d);
  expect(res).toEqual({ seen: 1, replies: 1, failedAuth: 0 });
  expect(t.notifies()).toBe(1);
  expect(t.cursor()).toBe(5);
});

test("two replies in one run still alert once", async () => {
  const t = deps({ cursor: 4, peek: [reply(5), reply(9)] });
  const res = await checkReplies(t.d);
  expect(res).toEqual({ seen: 2, replies: 2, failedAuth: 0 });
  expect(t.notifies()).toBe(1);
  expect(t.cursor()).toBe(9);
});

test("a message that is not a reply stays silent but still moves the cursor", async () => {
  const t = deps({ cursor: 4, peek: [plainMail(5)] });
  const res = await checkReplies(t.d);
  expect(res).toEqual({ seen: 1, replies: 0, failedAuth: 0 });
  expect(t.notifies()).toBe(0);
  expect(t.cursor()).toBe(5);
});

test("a reply that fails the auth check is counted and alerts nothing", async () => {
  const t = deps({ cursor: 4, peek: [badAuth(5)] });
  const res = await checkReplies(t.d);
  expect(res).toEqual({ seen: 1, replies: 0, failedAuth: 1 });
  expect(t.notifies()).toBe(0);
  expect(t.cursor()).toBe(5);
});

test("a throwing notify leaves the cursor so the next run tries again", async () => {
  const t = deps({
    cursor: 4,
    peek: [reply(5)],
    notify: async () => { throw new Error("alert down"); },
  });
  await expect(checkReplies(t.d)).rejects.toThrow("alert down");
  expect(t.cursor()).toBe(4);
});

test("a throwing peek propagates", async () => {
  const t = deps({
    cursor: 4,
    peekHeaders: async () => { throw new Error("imap gone"); },
  });
  await expect(checkReplies(t.d)).rejects.toThrow("imap gone");
  expect(t.cursor()).toBe(4);
});

test("an unparseable message is skipped and the loop goes on", async () => {
  const t = deps({
    cursor: 4,
    peek: [
      { uid: 5, raw: "" },
      reply(6),
    ],
  });
  const res = await checkReplies(t.d);
  expect(res.replies).toBe(1);
  expect(t.notifies()).toBe(1);
  expect(t.cursor()).toBe(6);
});
test("a reply from a muted sender stays silent and still moves the cursor", async () => {
  const t = deps({ cursor: 1, peek: [reply(5)], mutedSenders: mutedSenderSet("someone@example.com, NOVA@news.example.com") });
  const counts = await checkReplies(t.d);
  expect(counts.replies).toBe(0);
  expect(t.notifies()).toBe(0);
  expect(t.cursor()).toBe(5);
});
