// CODE-NOTIFY-02: a phone woken by the empty closed-app push asks the hub what is waiting. The route answers the signed-in adult about
// their own coding alerts of the last 10 minutes, rechecks the age and Code gates every call, and never carries question text, a
// command, a file, a repository or a branch (rule 6a). Titles are the session's own, only with "Show session names" on.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { conversations, grants, notificationDeliveries, people, sessions, settingsValues } from "@/db/schema";
import { newPersonId } from "@/lib/id";
import { nextHlc } from "@/lib/hlc";
import { invalidatePass } from "@/lib/filter/pass";
import { listPending, trigger } from "@/lib/notifications";
import { createCodingSession } from "@/lib/codingSessions";
import { __resetSettingsCacheForTests, setHouseholdSettingValue } from "@/lib/settings";
import { __setClosedPushSenderForTests, __setClosedPushKeysForTests } from "@/lib/closedBrowserPush";
import { __resetClosedPushSeenForTests, __seenCountForTests, markWaitingSeen, WAITING_WINDOW_MS } from "@/lib/closedPushWaiting";
import { generateVapidKeys } from "@/lib/webPush";
import type { PersonRow } from "@/types";
import { TestClient } from "./client";
import { input, startRig } from "./codingRig";

const WAITING = "/api/notifications/closed-push/waiting";
const SEEN = "/api/notifications/closed-push/seen";
let rig: ReturnType<typeof startRig>;
beforeEach(() => { rig = startRig(); __resetClosedPushSeenForTests(); __setClosedPushKeysForTests(generateVapidKeys()); __setClosedPushSenderForTests(async () => new Response(null, { status: 201 })); });
afterEach(() => { rig.restore(); __setClosedPushSenderForTests(); });

async function signed(role: "owner" | "adult" | "teen" | "child", name: string) {
  const now = new Date().toISOString(), id = newPersonId();
  db.insert(people).values({ id, displayName: name, nickname: null, bio: null, accent: null, role, birthdate: null, avatarSeed: name, source: "local", localOnly: false, createdAt: now, updatedAt: now, deletedAt: null, hlc: "1:0:abcdefgh", enabled: true, guestExpiresAt: null, memorializedAt: null } as never).run();
  const token = `test-${id}`;
  db.insert(sessions).values({ id: `sess-${id}`, personId: id, tokenHash: createHash("sha256").update(token).digest("hex"), createdAt: now, expiresAt: new Date(Date.now() + 3_600_000).toISOString() }).run();
  const client = new TestClient(); client.setCookieForTests(token);
  const person = db.select().from(people).where(eq(people.id, id)).get()! as PersonRow;
  return { client, person };
}
const optIn = (client: TestClient) => client.put("/api/notifications/closed-push/device", { deviceId: "browser-device-123", endpoint: "https://fcm.googleapis.com/fcm/send/abc", expiresAt: null });
function personSetting(p: PersonRow, key: string, value: unknown) {
  const row = { scope: `person:${p.id}`, key, value: JSON.stringify(value), hlc: "1:0:abcdef", source: "user" as const, updatedAt: new Date().toISOString() };
  db.insert(settingsValues).values(row).onConflictDoUpdate({ target: [settingsValues.scope, settingsValues.key], set: row }).run();
  __resetSettingsCacheForTests(); // a row written straight to the store: the settings cache is rebuilt on the next read
}
function chatFor(sessionId: string, personId: string): string {
  const at = new Date().toISOString(), id = `conv-${sessionId.slice(-8)}`;
  db.insert(conversations).values({ id, personId, surface: "chat", placement: "chat", mode: "chat", codingSessionId: sessionId, untrusted: true, title: "x", pinned: false, archived: false, status: "open", source: "hub", hlc: nextHlc(), createdAt: at, updatedAt: at } as never).run();
  return id;
}
/** An adult who opted in, with one coding session and its chat. */
async function adultWithSession(name = "Bramble", title = "Private plan") {
  const { client, person } = await signed("adult", name);
  expect((await optIn(client)).status).toBe(200);
  const session = createCodingSession(person, input({ title }));
  return { client, person, session, conversationId: chatFor(session.id, person.id) };
}
type Item = { id: string; kind: string; title: string; url: string };
const itemsOf = async (res: Response) => ((await res.json()) as { items: Item[] }).items;

describe("GET /api/notifications/closed-push/waiting", () => {
  test("the owner sees their own alert: kind, generic title and chat address, nothing else, never cached", async () => {
    const a = await adultWithSession();
    await trigger("coding.needs_you", { session: a.session.id, kind: "question" }, { personId: a.person.id });
    const res = await a.client.get(WAITING);
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toContain("no-store");
    const body = (await res.clone().json()) as { items: Record<string, unknown>[] };
    expect(body.items).toEqual([{ id: expect.any(String), kind: "question", title: "A coding session", url: `/chat?conversation=${a.conversationId}` }]);
    expect(JSON.stringify(body)).not.toMatch(/Private plan|repo|branch|command|waiting for your answer/i);
  });

  test("another person sees nothing of it, and a signed-out caller is refused", async () => {
    const a = await adultWithSession();
    await trigger("coding.needs_you", { session: a.session.id, kind: "question" }, { personId: a.person.id });
    const other = await signed("adult", "Clover"); await optIn(other.client);
    expect(await itemsOf(await other.client.get(WAITING))).toEqual([]);
    expect((await new TestClient().get(WAITING)).status).toBe(401);
  });

  test("Show session names off gives the generic title; on gives the session's own title", async () => {
    const a = await adultWithSession();
    await trigger("coding.session_done", { session: a.session.id }, { personId: a.person.id });
    expect((await itemsOf(await a.client.get(WAITING)))[0]).toEqual({ id: expect.any(String), kind: "done", title: "A coding session", url: `/chat?conversation=${a.conversationId}` });
    personSetting(a.person, "coding.person.closed_push_names", true);
    expect((await itemsOf(await a.client.get(WAITING)))[0]?.title).toBe("Private plan");
  });

  test("each kind maps to its fixed word, newest first, at most three", async () => {
    const a = await adultWithSession();
    for (const kind of ["question", "approval", "review"]) await trigger("coding.needs_you", { session: a.session.id, kind }, { personId: a.person.id });
    await trigger("coding.session_done", { session: a.session.id }, { personId: a.person.id });
    const items = await itemsOf(await a.client.get(WAITING));
    expect(items).toHaveLength(3);
    expect(items.map((i) => i.kind).sort()).toEqual(["approval", "done", "review"]);
  });

  test("a teen with a Code grant and a child get an empty answer (age gate)", async () => {
    for (const role of ["teen", "child"] as const) {
      const minor = await signed(role, role === "teen" ? "Marlow" : "Nova");
      const at = new Date().toISOString();
      db.insert(grants).values({ id: `grant-${role}abcdef`, person: minor.person.id, action: "use:code", effect: "allow", grantedByPersonId: minor.person.id, createdAt: at, updatedAt: at, hlc: nextHlc() }).run();
      invalidatePass(minor.person.id);
      await trigger("coding.needs_you", { session: "csess-abcdef12", kind: "question" }, { personId: minor.person.id });
      const res = await minor.client.get(WAITING);
      expect(res.status).toBe(200);
      expect(await itemsOf(res)).toEqual([]);
    }
  });

  test("coding turned off, or the person's Coding sessions switch off, gives no coding items", async () => {
    const a = await adultWithSession();
    await trigger("coding.needs_you", { session: a.session.id, kind: "question" }, { personId: a.person.id });
    expect(await itemsOf(await a.client.get(WAITING))).toHaveLength(1);
    setHouseholdSettingValue("coding.enabled", false);
    expect(await itemsOf(await a.client.get(WAITING))).toEqual([]);
    setHouseholdSettingValue("coding.enabled", true);
    personSetting(a.person, "coding.person.closed_push", false);
    expect(await itemsOf(await a.client.get(WAITING))).toEqual([]);
  });

  test("a person who never opted in a device, and an alert older than 10 minutes, are not shown", async () => {
    const a = await adultWithSession();
    await trigger("coding.needs_you", { session: a.session.id, kind: "question" }, { personId: a.person.id });
    db.update(notificationDeliveries).set({ createdAt: new Date(Date.now() - 11 * 60_000).toISOString() }).where(eq(notificationDeliveries.recipientId, a.person.id)).run();
    expect(await itemsOf(await a.client.get(WAITING))).toEqual([]);
    const b = await signed("adult", "Daisy");
    const s = createCodingSession(b.person, input()); chatFor(s.id, b.person.id);
    await trigger("coding.needs_you", { session: s.id, kind: "question" }, { personId: b.person.id });
    expect(await itemsOf(await b.client.get(WAITING))).toEqual([]);
  });

  test("POST seen marks only the ids named: five waiting, three shown, so the other two still show next time", async () => {
    const a = await adultWithSession();
    for (let i = 0; i < 5; i++) await trigger("coding.needs_you", { session: a.session.id, kind: "question" }, { personId: a.person.id });
    const rows = db.select().from(notificationDeliveries).where(eq(notificationDeliveries.recipientId, a.person.id)).all();
    rows.forEach((row, i) => db.update(notificationDeliveries).set({ createdAt: new Date(Date.now() - (5 - i) * 1000).toISOString() }).where(eq(notificationDeliveries.id, row.id)).run());
    const first = await itemsOf(await a.client.get(WAITING));
    expect(first).toHaveLength(3);
    expect((await a.client.post(SEEN, { ids: first.map((i) => i.id) })).status).toBe(204);
    const second = await itemsOf(await a.client.get(WAITING));
    expect(second).toHaveLength(2);
    expect(new Set([...first, ...second].map((i) => i.id)).size).toBe(5);
    // An alert that arrives between the ask and the mark is not hidden.
    const third = await itemsOf(await a.client.get(WAITING));
    await trigger("coding.needs_you", { session: a.session.id, kind: "review" }, { personId: a.person.id });
    await a.client.post(SEEN, { ids: third.map((i) => i.id) });
    const fourth = await itemsOf(await a.client.get(WAITING));
    expect(fourth).toHaveLength(1);
    expect(fourth[0]!.kind).toBe("review");
  });

  test("seen is per person and per delivery: another person's POST of these ids hides nothing, and a body without ids is refused", async () => {
    const a = await adultWithSession();
    const other = await adultWithSession("Clover", "Other plan");
    await trigger("coding.needs_you", { session: a.session.id, kind: "question" }, { personId: a.person.id });
    const mine = await itemsOf(await a.client.get(WAITING));
    expect((await other.client.post(SEEN, { ids: mine.map((i) => i.id) })).status).toBe(204);
    expect(await itemsOf(await a.client.get(WAITING))).toHaveLength(1);
    expect((await a.client.post(SEEN, {})).status).toBe(400);
  });

  test("asking never writes: a session with no chat yet answers the old address and no conversation is created", async () => {
    const { client, person } = await signed("adult", "Daisy");
    await optIn(client);
    const session = createCodingSession(person, input({ title: "No chat yet" }));
    await trigger("coding.needs_you", { session: session.id, kind: "question" }, { personId: person.id });
    const before = db.select().from(conversations).all().length;
    const items = await itemsOf(await client.get(WAITING));
    expect(items[0]?.url).toBe(`/apps/code/${session.id}`);
    expect(db.select().from(conversations).all().length).toBe(before);
  });

  test("the alert action and the waiting route resolve the same chat", async () => {
    const a = await adultWithSession();
    await trigger("coding.needs_you", { session: a.session.id, kind: "question" }, { personId: a.person.id });
    expect(listPending(a.person)[0]!.action).toEqual({ kind: "open_conversation", conversationId: a.conversationId });
    expect((await itemsOf(await a.client.get(WAITING)))[0]!.url).toBe(`/chat?conversation=${a.conversationId}`);
  });
});

describe("the send path and the seen record", () => {
  const flush = () => new Promise((resolve) => setTimeout(resolve, 20));
  test("a coding alert pushes while Code is admitted and never after it is turned off or paused (architect condition 3)", async () => {
    const a = await adultWithSession();
    const sent: string[] = [];
    __setClosedPushSenderForTests(async (url) => { sent.push(url); return new Response(null, { status: 201 }); });
    await trigger("coding.needs_you", { session: a.session.id, kind: "question" }, { personId: a.person.id }); await flush();
    expect(sent).toHaveLength(1);
    setHouseholdSettingValue("coding.enabled", false);
    await trigger("coding.needs_you", { session: a.session.id, kind: "question" }, { personId: a.person.id }); await flush();
    expect(sent).toHaveLength(1);
    setHouseholdSettingValue("coding.enabled", true);
    setHouseholdSettingValue("coding.paused", true);
    await trigger("coding.session_done", { session: a.session.id }, { personId: a.person.id }); await flush();
    expect(sent).toHaveLength(1);
    setHouseholdSettingValue("coding.paused", false);
    await trigger("coding.session_done", { session: a.session.id }, { personId: a.person.id }); await flush();
    expect(sent).toHaveLength(2);
  });

  test("a person who stops asking leaves nothing behind: expired records are swept when anyone else writes", async () => {
    const a = await adultWithSession();
    const b = await adultWithSession("Clover", "Other plan");
    await trigger("coding.needs_you", { session: a.session.id, kind: "question" }, { personId: a.person.id });
    await trigger("coding.needs_you", { session: b.session.id, kind: "question" }, { personId: b.person.id });
    const idsOf = async (c: TestClient) => (await itemsOf(await c.get(WAITING))).map((i) => i.id);
    const t0 = Date.now();
    markWaitingSeen(a.person, await idsOf(a.client), t0);
    expect(__seenCountForTests()).toBeGreaterThanOrEqual(1);
    const before = __seenCountForTests();
    markWaitingSeen(b.person, await idsOf(b.client), t0 + 16 * 60_000);
    expect(__seenCountForTests()).toBe(before); // a's expired record went, b's new one came
    markWaitingSeen(b.person, [], t0 + 40 * 60_000);
    expect(__seenCountForTests()).toBe(0);
    expect(WAITING_WINDOW_MS).toBeLessThan(15 * 60_000);
  });
});

describe("the coding deliveries keep today's fixed words and now carry the session", () => {
  test("coding.session_done carries the session id in its values; the row text and the type link are fixed", async () => {
    const a = await adultWithSession();
    await trigger("coding.session_done", { session: a.session.id }, { personId: a.person.id });
    const row = db.select().from(notificationDeliveries).where(eq(notificationDeliveries.recipientId, a.person.id)).get()!;
    expect(row.text).toBe("A coding session finished its work.");
    expect(JSON.parse(row.values!)).toEqual({ session: a.session.id });
    expect(row.text).not.toContain("Private plan");
  });
});
