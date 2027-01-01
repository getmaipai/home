import { beforeEach, describe, expect, test } from "bun:test";
import { TestClient } from "../client";
import { resetDb } from "../reset-db";
import { __setChoicesFetchForTests } from "@/lib/stackChoicesForward";
import { db } from "@/db";
import { linkedAccounts, mediaCollections, mediaSources, videoAccountOutbox, videoAccountSync } from "@/db/schema";
import { eq } from "drizzle-orm";
import { encryptSecret } from "@/lib/secrets";

let calls: { path: string; body: any }[] = [];
let answers: Record<string, any> = {};
let pushAnswer: any = { ok: true };

function fakeStack() {
  __setChoicesFetchForTests((async (input: string | URL | Request, init?: RequestInit) => {
    const path = new URL(String(input)).pathname;
    const body = init?.body ? JSON.parse(String(init.body)) : {};
    calls.push({ path, body });
    if (path.endsWith("/list")) return Response.json(answers[`${body.list}:${body.continuation ?? ""}`] ?? { items: [], continuation: null, complete: true });
    if (path.endsWith("/push")) return pushAnswer?.error ? Response.json(pushAnswer, { status: 400 }) : Response.json(pushAnswer);
    return Response.json({ error: "unexpected request" }, { status: 500 });
  }) as typeof fetch);
}

async function adultClient() {
  const c = new TestClient();
  await c.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  const person = (await (await c.get("/api/auth/me")).json()) as { id: string };
  const at = new Date().toISOString();
  db.insert(linkedAccounts).values({ id: "lac-youtube-test001", personId: person.id, provider: "youtube", account: "YouTube", label: null, auth: "oauth", verbs: ["video_read", "video_write"], grantedScopes: [], status: "active", expiresAt: null, lastCheckedAt: at, secretEncrypted: encryptSecret(JSON.stringify({ access_token: "access-secret", refresh_token: "refresh-secret", access_expires_at: new Date(Date.now() + 3_600_000).toISOString() })), createdAt: at, revokedAt: null, provenance: "test", hlc: "1:0:aaaaaa", updatedAt: at }).run();
  return c;
}

beforeEach(() => { resetDb(); calls = []; answers = {}; pushAnswer = { ok: true }; fakeStack(); });

describe("account media sync", () => {
  test("fetches all pages and does not tombstone on a partial listing", async () => {
    const c = await adultClient();
    answers["subscriptions:"] = { items: [{ kind: "channel", id: "chan1", title: "Channel" }], continuation: "next", complete: false };
    answers["subscriptions:next"] = { items: [], continuation: null, complete: true };
    const response = await c.post("/api/accounts/video-link/sync");
    expect(response.status).toBe(200);
    expect(calls.filter(x => x.path.endsWith("/list") && x.body.list === "subscriptions").map(x => x.body.continuation ?? null)).toEqual([null, "next"]);
    expect(calls.every(x => x.body.background === true)).toBe(true);
  });

  test("an empty complete listing never tombstones, and playlist reads always name a playlist", async () => {
    const c = await adultClient();
    answers["subscriptions:"] = { items: [], continuation: null, complete: true };
    answers["playlists:"] = { items: [], continuation: null, complete: true };
    await c.post("/api/accounts/video-link/sync");
    expect(calls.filter(x => x.path.endsWith("/list") && x.body.list === "playlist")).toHaveLength(0);
    expect(calls.filter(x => x.path.endsWith("/list") && x.body.list === "playlist").every(x => !!x.body.playlist_id)).toBe(true);
  });

  test("a Stack service stop halts reads and leaves later outbox work queued", async () => {
    const c = await adultClient();
    __setChoicesFetchForTests((async (input: string | URL | Request, init?: RequestInit) => {
      const path = new URL(String(input)).pathname;
      const body = init?.body ? JSON.parse(String(init.body)) : {};
      calls.push({ path, body });
      if (path.endsWith("/list")) return Response.json({ code: "service_stopped", error: "wall stopped" }, { status: 503 });
      return Response.json({ ok: true });
    }) as typeof fetch);
    db.insert(videoAccountOutbox).values({ id: "push-test-1", personId: (await (await c.get("/api/auth/me")).json() as { id: string }).id, action: "like", remoteId: "video1", status: "pending", error: null, createdAt: new Date().toISOString(), finishedAt: null }).run();
    await c.post("/api/accounts/video-link/sync");
    expect(calls.filter(x => x.path.endsWith("/push"))).toHaveLength(0);
    expect(calls.filter(x => x.path.endsWith("/list"))).toHaveLength(1);
  });

  test("records failed pushes without dropping them and exposes status", async () => {
    const c = await adultClient();
    pushAnswer = { error: "blocked by provider", code: "blocked" };
    const pushed = await c.post("/api/accounts/video-link/push", { action: "like", id: "video1" });
    expect(pushed.status).toBe(200);
    const status = await c.get("/api/accounts/video-link/sync");
    expect(JSON.stringify(await status.json())).toContain("blocked by provider");
  });

  test("refuses a child profile", async () => {
    const owner = await adultClient();
    const made = await owner.post("/api/people", { displayName: "Kid", role: "child", secret: "childsecret" });
    const child = new TestClient();
    await child.post("/api/auth/verify-secret", { personId: (await made.json() as { id: string }).id, secret: "childsecret" });
    expect((await child.post("/api/accounts/video-link/sync")).status).toBe(403);
  });
});

const VIDEO = "abcdefghij1";
const OTHER = "abcdefghij2";
const video = (id: string) => ({ kind: "video", id, title: `Video ${id}`, channel_id: "UCaaaaaaaaaaaaaaaaaaaaaa" });
const page = (...items: unknown[]) => ({ items, continuation: null, complete: true });
const sync = async (c: TestClient) => (await (await c.post("/api/accounts/video-link/sync")).json()) as { status: string };
const entries = (kind: string) => db.select().from(mediaCollections).where(eq(mediaCollections.kind, kind)).all().filter((row) => !row.deletedAt).flatMap((row) => JSON.parse(row.items) as unknown[]);

describe("what sync removes", () => {
  test("an empty or partial answer removes nothing; a complete listing removes only what is gone", async () => {
    const c = await adultClient();
    answers["liked:"] = page(video(VIDEO), video(OTHER));
    await sync(c);
    expect(entries("liked")).toHaveLength(2);
    answers["liked:"] = page();
    await sync(c);
    expect(entries("liked")).toHaveLength(2);
    answers["liked:"] = { items: [video(VIDEO)], continuation: null, complete: false };
    await sync(c);
    expect(entries("liked")).toHaveLength(2);
    answers["liked:"] = page(video(VIDEO));
    await sync(c);
    expect(entries("liked")).toHaveLength(1);
  });

  test("a video the person had already added is never taken out", async () => {
    const c = await adultClient();
    answers["watch_later:"] = page(video(VIDEO));
    await sync(c);
    // Sync state is gone, as after unlinking and linking again: the entry is now the person's.
    db.delete(videoAccountSync).run();
    await sync(c);
    answers["watch_later:"] = page(video(OTHER));
    await sync(c);
    expect(entries("watch_later")).toHaveLength(2);
  });

  test("subscriptions save nothing, leave the person's own follow alone, and are removed when gone", async () => {
    const c = await adultClient();
    const mine = { kind: "channel", id: "UCbbbbbbbbbbbbbbbbbbbbbb", title: "Mine" };
    const theirs = { kind: "channel", id: "UCcccccccccccccccccccccc", title: "Theirs" };
    const owner = db.select().from(linkedAccounts).get()!.personId;
    db.insert(mediaSources).values({ id: "msrc-own000001", kind: "channel", scope: "person", ownerPersonId: owner, label: "Own follow", url: `https://www.youtube.com/channel/${mine.id}`, rootKinds: '["video"]', visibleTo: JSON.stringify([owner]), paused: false, createdAt: new Date().toISOString(), hlc: "1:0:aaaaaa", provenance: `person:${owner}` }).run();
    answers["subscriptions:"] = page(mine, theirs);
    await sync(c);
    let sources = db.select().from(mediaSources).all();
    expect(sources).toHaveLength(2);
    expect(sources.find((s) => s.id === "msrc-own000001")!.paused).toBe(false);
    expect(sources.find((s) => s.label === "Theirs")!.paused).toBe(true);
    answers["subscriptions:"] = page(mine);
    await sync(c);
    sources = db.select().from(mediaSources).all();
    expect(sources.find((s) => s.label === "Theirs")!.deletedAt).not.toBeNull();
    expect(sources.find((s) => s.id === "msrc-own000001")!.deletedAt).toBeNull();
  });

  test("a playlist is followed by its id, and goes to the trash when the account no longer has it", async () => {
    const c = await adultClient();
    const first = { kind: "playlist", id: "PL1", title: "Same name" };
    const second = { kind: "playlist", id: "PL2", title: "Same name" };
    answers["playlists:"] = page(first, second);
    answers["playlist:"] = page(video(VIDEO));
    await sync(c);
    await sync(c);
    const live = () => db.select().from(mediaCollections).where(eq(mediaCollections.kind, "playlist")).all().filter((row) => !row.deletedAt);
    expect(live()).toHaveLength(2);
    answers["playlists:"] = page(first);
    await sync(c);
    expect(live()).toHaveLength(1);
  });

  test("a wall stop ends the run and keeps the change for later; unlinking drops it", async () => {
    const c = await adultClient();
    pushAnswer = { error: "The household has used today's requests to this service.", code: "service_cap" };
    await c.post("/api/accounts/video-link/push", { action: "like", id: VIDEO });
    expect(db.select().from(videoAccountOutbox).get()!.status).toBe("pending");
    await c.delete("/api/accounts/video-link");
    expect(db.select().from(videoAccountOutbox).all()).toHaveLength(0);
  });
});
