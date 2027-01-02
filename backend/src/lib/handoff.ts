// HANDOFF-01 (docs/design/media-handoff-2026-10-17.md): which screens a person owns, what each is playing, and who may send to
// which. Presence is read only by its own person and no log line carries a media id, a position or an id next to playback.
import { isGuestRole } from "@/lib/audience";
import { and, eq, sql } from "drizzle-orm";
import { MediaPresence } from "@maipai/spec/gen/ts/media-presence.js";
import { db } from "@/db";
import { deviceStates, deviceTokens, devices } from "@/db/schema";
import { issueDeviceCommand, isDeviceConnected, PLAY_COMMAND_MS } from "@/lib/deviceCommands";
import { readableItem } from "@/lib/media/access";
import { mediaTimeUpRefusal } from "@/lib/media/watchTime";
import type { PersonRow } from "@/types";

/** Send one item to a screen of the person's own, with the same checks for the route and for Chat. */
export function playOnScreen(person: PersonRow, targetId: string, sent: { media_id: string; position_s: number }): "ok" | "not_yours" | "cant_play" | "off" {
  const target = ownScreens(person).find((row) => row.id === targetId);
  // Another person's screen and a missing one read the same: a refusal must not say a screen exists.
  if (!target || !mayCastTo(person, target)) return "not_yours";
  if ((!sent.media_id.startsWith("youtube:") && !readableItem(person, sent.media_id)) || mediaTimeUpRefusal(person)) return "cant_play";
  if (!isDeviceConnected(target.id)) return "off";
  issueDeviceCommand(target.id, "play_media", sent, PLAY_COMMAND_MS);
  return "ok";
}

export const PRESENCE_STALE_MS = 10 * 60_000;
const SCREEN_KINDS = ["browser", "tv", "desktop", "phone", "pod"];
export type ScreenRow = typeof devices.$inferSelect;

/** The whole table of section 4: your own screens only, never a robot, never a guest. An admin gets no exception. */
export function mayCastTo(sender: Pick<PersonRow, "id" | "role">, target: Pick<ScreenRow, "personId" | "kind">): boolean {
  return !isGuestRole(sender.role) && target.personId === sender.id && SCREEN_KINDS.includes(target.kind);
}

export function ownScreens(person: PersonRow): ScreenRow[] {
  return db.select().from(devices).where(eq(devices.personId, person.id)).all().filter((row) => mayCastTo(person, row));
}

/** A browser screen row: the person's own, with no token (a token row belongs to a paired device, never to a browser tab). */
export function ownBrowserScreen(person: PersonRow, id: string): ScreenRow | null {
  const row = ownScreens(person).find((screen) => screen.id === id);
  if (!row) return null;
  return db.select({ id: deviceTokens.id }).from(deviceTokens).where(eq(deviceTokens.deviceId, id)).get() ? null : row;
}

export function sweepStalePresence(now = Date.now()): void {
  db.update(deviceStates).set({ media: null })
    .where(sql`${deviceStates.media} IS NOT NULL AND json_extract(${deviceStates.media}, '$.updated_at') < ${new Date(now - PRESENCE_STALE_MS).toISOString()}`).run();
}

export function setMediaPresence(deviceId: string, presence: { media_id: string; position_s: number; playing: boolean } | null): void {
  sweepStalePresence();
  if (!presence) return clearMediaPresence(deviceId);
  const updated_at = new Date().toISOString();
  const media = MediaPresence.parse({ ...presence, updated_at });
  db.insert(deviceStates).values({ deviceId, media, reportedAt: updated_at }).onConflictDoUpdate({ target: deviceStates.deviceId, set: { media } }).run();
}

export function clearMediaPresence(deviceId: string): void {
  db.update(deviceStates).set({ media: null }).where(eq(deviceStates.deviceId, deviceId)).run();
}

/** The person's own screens that played something in the last 10 minutes, newest first. */
export function freshMediaPresence(person: PersonRow, now = Date.now()): { device: ScreenRow; media: MediaPresence }[] {
  sweepStalePresence(now);
  return db.select({ device: devices, media: deviceStates.media }).from(deviceStates).innerJoin(devices, eq(devices.id, deviceStates.deviceId))
    .where(and(eq(devices.personId, person.id), sql`${deviceStates.media} IS NOT NULL`)).all()
    .flatMap((row) => (row.media && mayCastTo(person, row.device) ? [{ device: row.device, media: row.media }] : []))
    .sort((a, b) => b.media.updated_at.localeCompare(a.media.updated_at));
}

/** Browser rows a person may collect before the oldest is used again: storage gets cleared, and a loop must not fill Devices. */
export const MAX_BROWSER_SCREENS = 10;

export function reusableScreen(person: PersonRow): ScreenRow | null {
  const browsers = ownScreens(person).filter((row) => row.kind === "browser" && ownBrowserScreen(person, row.id));
  return browsers.length < MAX_BROWSER_SCREENS ? null : browsers.sort((a, b) => a.updatedAt.localeCompare(b.updatedAt))[0]!;
}
