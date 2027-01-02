// What follows from a heard line's source label, beyond answering it or not (docs/design/source-from-room-map-2026-12-31.md): a line
// from a screen marks media as heard for that bot, and a bearing that keeps talking with no screen on the map earns one aimed look so
// the map can learn what is there. A bot with no room map at all gets a whole look-around instead (robotRoomLook.ts). The label itself is decided in robotSourceLabel.ts; nothing here decides a source.
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { people } from "@/db/schema";
import type { PersonRow } from "@/types";
import { audienceBand, isGuestRole } from "@/lib/audience";
import { getDeviceById } from "@/lib/devices";
import { aimedPicture, glanceAim } from "@/lib/findAim";
import { noteMediaSound, takeScreenTurn } from "@/lib/perception/mediaDialogue";
import { reactionFollowingOn } from "@/lib/perception/reactionListening";
import { noteOrdinaryPicture } from "@/lib/placeSighting";
import { currentPlace } from "@/lib/placeRoom";
import { geometryOf } from "@/lib/robotGeometry";
import { robotQuiet } from "@/lib/robotQuiet";
import { lookAroundRoom, roomLookDue, stopRoomLook } from "@/lib/robotRoomLook";
import { sourceLabelerFor, type SourceLabel } from "@/lib/robotSourceLabel";
import { noteDeviceTurnStage } from "@/lib/robotTurnTrace";
import { robotVisionMode } from "@/lib/robotVision";

/** Rule I9's limits for a look nobody asked for: the camera is on all the time, the bot is an adult household member's, and it is not
 * in quiet hours. A bot that is held or lying down refuses the aim itself. */
export function freshLookAllowed(deviceId: string, now = Date.now()): boolean {
  if (robotVisionMode(deviceId) !== "continual" || robotQuiet(deviceId, now)) return false;
  const device = getDeviceById(deviceId);
  const person = device ? (db.select().from(people).where(eq(people.id, device.personId)).get() as PersonRow | undefined) : undefined;
  return !!person && !isGuestRole(person.role) && audienceBand(person) === "adult";
}

/** Called once for each heard line after its label is settled. `answered` is true when the bot takes the line as its turn. */
export function afterSourceLine(deviceId: string, label: SourceLabel, answered: boolean, now = Date.now()): void {
  try {
    // Rule I1: only a bot that follows reactions and listens all the time keeps anything about what a screen says.
    if (label.source === "screen" && reactionFollowingOn(deviceId)) noteMediaSound(deviceId, "music_tv", now);
    if (answered) stopRoomLook(deviceId);
    // An answered line means the bot is about to speak and face the person: no look then.
    if (answered || label.source === "person" || label.source === "own_voice" || !freshLookAllowed(deviceId, now)) return;
    // No room map at all comes first: talk the bot does not answer is the moment to learn the room, whatever is talking.
    if (roomLookDue(deviceId, now)) { void lookAroundRoom(deviceId, now).catch(() => undefined); return; }
    const yawDeg = sourceLabelerFor(deviceId).freshLookDue(now);
    if (yawDeg === null) return;
    void aimedPicture(deviceId, yawDeg, now).then((result) => (result ? noteOrdinaryPicture(deviceId, result.jpeg, result.pose, { deliberate: true }) : undefined)).catch(() => undefined);
  } catch { /* what follows a label never delays or fails the line */ }
}

/** What only rides along with a turn (a title, heard words, a player's line) would turn the head on every unrelated reply while a
 * television is on, so it does so at most once in this long. A tool result about the screen is not held back. */
const PASSIVE_GLANCE_EVERY_MS = 120_000;
const lastGlance = new Map<string, number>();
let glanceClock: () => number = Date.now;
export function __setGlanceClockForTests(clock: (() => number) | null): void { glanceClock = clock ?? Date.now; }

/** Called as a robot's spoken answer starts. An answer that had the screen to hand (a tool result about it, or less often what rode
 * along with the turn) gets what a person asked about it does: one short look at the television the room map remembers. Nothing after
 * an aimed picture, for a bot with no head, no current room or no television, or whose camera is off (every aim takes a picture). */
export function glanceAtTelevision(deviceId: string, turnId: string): void {
  try {
    const how = takeScreenTurn(turnId);
    if (how !== "used" && how !== "context") return;
    const now = glanceClock();
    if (how === "context" && now - (lastGlance.get(deviceId) ?? -Infinity) < PASSIVE_GLANCE_EVERY_MS) return;
    if (!geometryOf(deviceId) || !currentPlace(deviceId) || robotVisionMode(deviceId) === "none") return;
    const yawDeg = sourceLabelerFor(deviceId).televisionBearing();
    if (yawDeg === null || !glanceAim(deviceId, yawDeg)) return;
    lastGlance.set(deviceId, now);
    noteDeviceTurnStage(deviceId, "robot_action", { reason: "aim:glance" });
  } catch { /* a look never delays or fails the answer */ }
}
