// A saved YouTube video is also a media item with its own id, so the generic item routes must hold it to the web video rules:
// artwork, details, bytes and kept copies, for a child profile and on a screen the whole room sees.
import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { resetDb } from "../reset-db";
import { childClient } from "./relaySupport";
import { TestClient } from "../client";
import { db } from "@/db";
import { mediaItems, mediaSources, people, sessions } from "@/db/schema";
import { createDevice, setDeviceOfflineScope } from "@/lib/devices";
import { issueDeviceToken } from "@/lib/deviceTokens";
import { stampMediaById } from "@/lib/filter/ratingsSweep";
import { nextHlc } from "@/lib/hlc";

const ITEM = "media-youtube1";
const dirs: string[] = [];
beforeEach(() => resetDb());
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

/** One saved video in a household folder that names nobody, so the web video rules refuse it to a child. */
async function saved() {
  await childClient();
  const rows = db.select().from(people).all();
  const adult = rows.find((row) => row.role !== "child")!;
  const child = rows.find((row) => row.role === "child")!;
  const root = mkdtempSync(join(tmpdir(), "maipai-saved-")); dirs.push(root);
  writeFileSync(join(root, "nova.mp4"), "0123456789");
  writeFileSync(join(root, "cover.jpg"), "picture");
  const now = new Date().toISOString();
  db.insert(mediaSources).values({ id: "msrc-youtube1", kind: "root", scope: "household", label: "Videos", rootPath: root, rootKinds: JSON.stringify(["video"]), createdAt: now, hlc: nextHlc(), provenance: "hub", visibleTo: JSON.stringify("household") }).run();
  db.insert(mediaItems).values({ id: ITEM, sourceId: "msrc-youtube1", kind: "video", externalId: "aaaaaaaaaaa", external: JSON.stringify({ extractor: "youtube", id: "aaaaaaaaaaa", url: null, channel_id: null, channel_name: null, published_at: null }), title: "Fixture", bandOk: "child", locRootId: "msrc-youtube1", locPath: "nova.mp4", mediaType: "video/mp4", durationS: 100, size: 10, videoCodec: "h264", playable: "original", fingerprint: "10-1767225600000", artwork: JSON.stringify({ path: "cover.jpg" }), addedAt: now, createdAt: now, hlc: nextHlc(), provenance: "hub" }).run();
  stampMediaById(ITEM);
  const signIn = async (personId: string, secret: string) => {
    const client = new TestClient();
    expect((await client.post("/api/auth/verify-secret", { personId, secret })).status).toBe(200);
    return client;
  };
  return { adult: await signIn(adult.id, "correcthorse"), child: await signIn(child.id, "0000"), adultId: adult.id, childId: child.id };
}

const ROUTES = [`/api/media/items/${ITEM}`, `/api/media/items/${ITEM}/artwork`, `/api/media/items/${ITEM}/content`];

test("a child gets no details, artwork or bytes of a saved video the rules refuse", async () => {
  const { adult, child } = await saved();
  for (const path of ROUTES) {
    expect([path, (await adult.get(path)).status]).toEqual([path, 200]);
    expect([path, (await child.get(path)).status]).toEqual([path, 404]);
  }
});

test("a shared screen gets no details, artwork or bytes of a saved video", async () => {
  const { adult, adultId } = await saved();
  const screen = createDevice("tv", "Living room", adultId);
  db.update(sessions).set({ deviceId: screen.id }).where(eq(sessions.personId, adultId)).run();
  for (const path of ROUTES) expect([path, (await adult.get(path)).status]).toEqual([path, 404]);
});

// Kept copies: a screen the room sees may never hold any (OFFLINE_NEVER_KINDS), and a child's device is still held to the rules.
test("a child's device cannot keep a saved video the rules refuse, and a shared screen keeps nothing", async () => {
  const { childId, adultId } = await saved();
  const offline = async (personId: string, kind: "phone" | "tv") => {
    const issued = issueDeviceToken(personId, kind, kind);
    setDeviceOfflineScope(issued.deviceId, ["media.offline"]);
    const headers = { authorization: `Bearer ${issued.token}` };
    const client = new TestClient();
    const paths = [`/api/media/offline/manifest?id=${ITEM}`, `/api/media/offline/file/media/${ITEM}`, `/api/media/offline/file/artwork/${ITEM}`, `/api/offline/manifest?kind=media&id=${ITEM}`, `/api/offline/file/media/${ITEM}`];
    return Promise.all(paths.map(async (path) => [path, (await client.get(path, headers)).status] as [string, number]));
  };
  for (const [path, status] of await offline(adultId, "phone")) expect([path, status]).toEqual([path, 200]);
  for (const [path, status] of await offline(childId, "phone")) expect([path, status]).toEqual([path, 404]);
  for (const [path, status] of await offline(adultId, "tv")) expect([path, status]).toEqual([path, 403]);
});

// The generic library lists: none of them may name a saved video on a screen the whole room sees.
const LISTS = ["/api/media/items", "/api/media/search?q=Fixture", "/api/continue", "/api/media/home", "/api/media/progress", "/api/media/collections"];

test("a shared screen's library lists name no saved video", async () => {
  const { adult, adultId } = await saved();
  expect((await adult.request(`/api/media/progress/${ITEM}`, { method: "PUT", body: { position: { seconds: 20 }, duration_s: 100 } })).status).toBe(200);
  const named = async () => Promise.all(LISTS.map(async (path) => {
    const response = await adult.get(path);
    return [path, response.status === 200 && (await response.text()).includes(ITEM)] as [string, boolean];
  }));
  const before = (await named()).filter(([, found]) => found).map(([path]) => path);
  expect(before).toContain("/api/media/items");
  const screen = createDevice("tv", "Living room", adultId);
  db.update(sessions).set({ deviceId: screen.id }).where(eq(sessions.personId, adultId)).run();
  expect((await named()).filter(([, found]) => found)).toEqual([]);
  console.log("listed before:", before.join(" "));
});
