// HANDOFF-01b: your own screens only, presence that ages out and is read by its own person, and a play command that dies in a minute.
import { beforeEach, expect, test } from "bun:test";
import { eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { deviceCommands, deviceStates, mediaItems, mediaSources, people } from "@/db/schema";
import { nextHlc } from "@/lib/hlc";
import { mediaAppData } from "@/lib/media/appHost";
import { stampSeededMedia } from "./support/stampSeeded";
import { createDevice } from "@/lib/devices";
import { issueDeviceCommand, PLAY_COMMAND_MS } from "@/lib/deviceCommands";
import { getDeviceState } from "@/lib/deviceStates";
import { freshMediaPresence, MAX_BROWSER_SCREENS, mayCastTo, ownScreens, PRESENCE_STALE_MS, setMediaPresence } from "@/lib/handoff";
import type { PersonRow } from "@/types";
import { resetDb } from "./reset-db";
import { TestClient } from "./client";

const client = new TestClient();
function video(id: string, bandOk = "child") {
  const now = new Date().toISOString();
  if (!db.select().from(mediaSources).all().some((row) => row.id === "msrc-test000")) db.insert(mediaSources).values({ id: "msrc-test000", kind: "root", scope: "household", ownerPersonId: null, label: "Test", rootMountId: null, rootPath: null, rootKinds: JSON.stringify(["video"]), visibleTo: JSON.stringify("household"), feedId: null, url: null, station: null, productionId: null, extractor: null, createdAt: now, hlc: nextHlc(), provenance: "test" }).run();
  db.insert(mediaItems).values({ id, kind: "video", title: id, subtitle: null, description: null, sourceId: "msrc-test000", parentId: null, locFileId: null, locRootId: null, locPath: null, locUrl: `https://example.test/${id}`, mediaType: "video/mp4", durationS: 12, size: 1, width: 1, height: 1, videoCodec: null, audioCodec: null, playable: "original", artwork: null, previews: null, chapters: "[]", subtitles: "[]", lyrics: null, lockedFields: null, series: null, season: null, episode: null, artist: null, album: null, albumArtist: null, madeArtistId: null, musicbrainzRecordingId: null, musicbrainzArtistId: null, musicbrainzReleaseGroupId: null, musicbrainzCheckedKey: null, trackNo: null, discNo: null, year: null, genre: null, author: null, narrator: null, seriesIndex: null, locatorKind: "none", external: null, externalId: null, advisoryExplicit: false, advisorySource: "tag", bandOk, verifiedByPersonId: null, addedAt: now, fingerprint: null, hidden: false, lastSeenScan: null, missingSince: null, pages: null, probeFailedFp: null, deletedAt: null, trashUntil: null, createdAt: now, hlc: nextHlc(), provenance: "test" }).run(); stampSeededMedia();
}
let me: PersonRow;
beforeEach(async () => {
  resetDb();
  await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  const id = ((await (await client.get("/api/auth/me")).json()) as { id: string }).id;
  me = db.select().from(people).where(eq(people.id, id)).get() as PersonRow;
});

test("the send table: your own screens only, never a robot, never a guest, no admin exception", () => {
  expect(mayCastTo(me, { personId: me.id, kind: "browser" })).toBe(true);
  expect(mayCastTo(me, { personId: "person-pippa", kind: "browser" })).toBe(false);
  expect(mayCastTo(me, { personId: me.id, kind: "robot" })).toBe(false);
  expect(mayCastTo({ id: me.id, role: "guest" }, { personId: me.id, kind: "browser" })).toBe(false);
});

test("a browser registers once, publishes what it plays, and another person's screen is refused", async () => {
  const first = (await (await client.post("/api/devices/me/screen", {})).json()) as { id: string };
  const again = (await (await client.post("/api/devices/me/screen", { device_id: first.id })).json()) as { id: string };
  expect(again.id).toBe(first.id);
  setMediaPresence(first.id, { media_id: "media-abc123", position_s: 40, playing: true });
  expect(freshMediaPresence(me)).toHaveLength(1);
  // A screen's row is not a robot state.
  expect(getDeviceState(first.id)).toBeNull();
  const other = createDevice("browser", "Chrome", me.id);
  const refused = await client.post(`/api/devices/device-nobody/play`, { media_id: "media-abc123", position_s: 1 });
  expect(refused.status).toBe(403);
  const unreadable = await client.post(`/api/devices/${other.id}/play`, { media_id: "media-abc123", position_s: 1 });
  expect(unreadable.status).toBe(403);
});

test("presence older than ten minutes reads as absent", () => {
  const screen = createDevice("browser", "Chrome", me.id);
  setMediaPresence(screen.id, { media_id: "media-abc123", position_s: 1, playing: false });
  expect(freshMediaPresence(me, Date.now() + PRESENCE_STALE_MS + 1000)).toHaveLength(0);
  expect(db.select({ media: deviceStates.media }).from(deviceStates).where(eq(deviceStates.deviceId, screen.id)).get()?.media).toBeNull();
});

test("a play command older than a minute is dropped", () => {
  const screen = createDevice("browser", "Chrome", me.id);
  issueDeviceCommand(screen.id, "play_media", { media_id: "media-abc123", position_s: 3 }, PLAY_COMMAND_MS);
  db.update(deviceCommands).set({ issuedAt: new Date(Date.now() - PLAY_COMMAND_MS - 1000).toISOString() }).where(eq(deviceCommands.deviceId, screen.id)).run();
  issueDeviceCommand(screen.id, "time", { hub_time: new Date().toISOString() });
  expect(db.select().from(deviceCommands).where(sql`kind = 'play_media'`).all()).toHaveLength(0);
});

test("continue here offers the other screen's item and position, not the asking screen's own", () => {
  video("media-video001");
  const phone = createDevice("browser", "Safari on iPhone", me.id);
  const desk = createDevice("browser", "Chrome on macOS", me.id);
  setMediaPresence(phone.id, { media_id: "media-video001", position_s: 7.6, playing: false });
  expect(mediaAppData(me, "video", "continue_here", { screen: desk.id })).toMatchObject([{ id: "media-video001", position_s: 7, copy_label: "On Safari on iPhone" }]);
  expect(mediaAppData(me, "video", "continue_here", { screen: phone.id })).toEqual([]);
});

test("a browser that keeps registering does not fill Devices", async () => {
  for (let i = 0; i < MAX_BROWSER_SCREENS + 3; i++) await client.post("/api/devices/me/screen", {});
  expect(ownScreens(me)).toHaveLength(MAX_BROWSER_SCREENS);
});
