// W3-B2 part A: how much a reply is worth. The mail body becomes one excerpt, the home's own model answers with a label,
// and only "silent" keeps a reply from counting. Nothing here stores mail content; the cursor is the only thing kept between runs.
import { beforeEach, expect, test } from "bun:test";
import { setHouseholdSettingValue } from "@/lib/settings";
import { resetDb } from "./reset-db";
import { checkReplies, mutedSenderSet, type ReplyAlertDeps } from "@/lib/accounts/replyAlerts";
import { replyExcerpt, replyWorth, type Worth } from "@/lib/accounts/replyWorth";
import type { ImapLike } from "@/lib/accounts/imap";

const ID = "mx.example.net";
const SENT_ID = "<sent-1@example.com>";

const reply = (uid: number) => ({
  uid,
  raw: `From: Sage Marlow <nova@news.example.com>\r\nSubject: re: hello\r\nIn-Reply-To: ${SENT_ID}\r\nMessage-ID: <r-${uid}@example.com>\r\nAuthentication-Results: ${ID}; dmarc=pass header.from=news.example.com\r\n\r\n`,
});

type DepsFixture = Partial<ReplyAlertDeps> & { peek?: Array<{ uid: number; raw: string }>; cursor?: number | null };

function deps(over: DepsFixture = {}) {
  const { cursor: initial, ...rest } = over;
  let cursor: number | null = initial === undefined ? null : initial;
  let notifies = 0;
  const asked: number[] = [];
  const d: ReplyAlertDeps = {
    authservId: ID,
    getCursor: () => cursor,
    setCursor: (uid) => { cursor = uid; },
    latestUid: async () => 40,
    sentIds: async () => new Set([SENT_ID]),
    peekHeaders: async (sinceUid) => (over.peek ?? []).filter((m) => m.uid > sinceUid),
    notify: async () => { notifies += 1; },
    ...rest,
  };
  // Set after the spread so the recording wrapper stays in place whatever worth the fixture passed.
  d.worth = async (uid, raw) => {
    asked.push(uid);
    const own = rest.worth;
    return own === undefined ? "digest" : await own(uid, raw);
  };
  return { d, cursor: () => cursor, notifies: () => notifies, asked };
}

/** A minimal imapflow stand-in: fetchOne answers a plain-text body, download hands back its bytes. */
function fakeImap(body: string): ImapLike {
  return {
    connect: async () => {},
    getMailboxLock: async () => ({ release: () => {} }),
    list: async () => [{ path: "Sent", specialUse: "\\Sent" }],
    search: async () => [],
    fetch: async () => new Map(),
    fetchOne: async () => ({ bodyStructure: [{ part: "1", type: "text", subtype: "plain" }] }),
    download: async () => ({ content: Buffer.from(body) }),
    logout: async () => {},
  };
}

test("a silent reply raises no alert but still moves the cursor", async () => {
  const t = deps({ cursor: 4, peek: [reply(5)], worth: async () => "silent" });
  const counts = await checkReplies(t.d);
  expect(counts.replies).toBe(0);
  expect(t.notifies()).toBe(0);
  expect(t.cursor()).toBe(5);
});

test("an alert reply notifies once", async () => {
  const t = deps({ cursor: 4, peek: [reply(5)], worth: async () => "alert" });
  const counts = await checkReplies(t.d);
  expect(counts.replies).toBe(1);
  expect(t.notifies()).toBe(1);
  expect(t.cursor()).toBe(5);
});

test("a digest reply notifies too, since no morning note runs yet", async () => {
  const t = deps({ cursor: 4, peek: [reply(5)], worth: async () => "digest" });
  const counts = await checkReplies(t.d);
  expect(counts.replies).toBe(1);
  expect(t.notifies()).toBe(1);
  expect(t.cursor()).toBe(5);
});

test("a throwing worth counts as a digest and still notifies", async () => {
  const t = deps({ cursor: 4, peek: [reply(5)], worth: async () => { throw new Error("model down"); } });
  const counts = await checkReplies(t.d);
  expect(counts.replies).toBe(1);
  expect(t.notifies()).toBe(1);
  expect(t.cursor()).toBe(5);
});

test("worth is asked for every reply past the checks, and never for a muted sender", async () => {
  const t = deps({ cursor: 4, peek: [reply(5), reply(6)], worth: async () => "alert" });
  await checkReplies(t.d);
  expect(t.asked).toEqual([5, 6]);

  const muted = deps({ cursor: 4, peek: [reply(5)], mutedSenders: mutedSenderSet("nova@news.example.com") });
  await checkReplies(muted.d);
  expect(muted.asked).toEqual([]);
  expect(muted.notifies()).toBe(0);
});

test("replyExcerpt puts the subject line in front of the message text", async () => {
  const text = await replyExcerpt(fakeImap("all good, see you tuesday"), 7, "re: hello");
  expect(text).toBe("Subject: re: hello\n\nall good, see you tuesday");
});

beforeEach(() => {
  resetDb();
  // The classifier call needs a configured Stack address, the same way every other stackFetch caller reads it.
  setHouseholdSettingValue("engines.stack.url", "http://127.0.0.1:8770");
});

test("replyWorth reads the label out of a 200 answer", async () => {
  const call = async (): Promise<Response> => Response.json({ label: "silent" });
  expect(await replyWorth("Subject: x\n\nbody", call)).toBe("silent");
});

test("replyWorth falls back to digest on a 502, a throw and an unknown label", async () => {
  const bad502 = async (): Promise<Response> => new Response("bad gateway", { status: 502 });
  expect(await replyWorth("Subject: x\n\nbody", bad502)).toBe("digest");

  const throws = async (): Promise<Response> => { throw new Error("stack gone"); };
  expect(await replyWorth("Subject: x\n\nbody", throws)).toBe("digest");

  const oddLabel = async (): Promise<Response> => Response.json({ label: "shout" });
  expect(await replyWorth("Subject: x\n\nbody", oddLabel)).toBe("digest");
});

test("the worth labels are exactly the three the classifier answers with", () => {
  const labels: Worth[] = ["alert", "digest", "silent"];
  expect(labels).toHaveLength(3);
});