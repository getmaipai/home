// A look-around Home runs itself, for a bot that has no room map (docs/design/source-from-room-map-2026-12-31.md, "A map that cannot
// heal while a screen plays"). A bot's own look-around stops the moment anyone speaks, and a television counts as someone, so in a room
// with a screen on the map never came back. Home knows what each heard line came from: it asks the bot for a handful of aimed pictures
// and feeds them to the survey it already has (lib/placeSurvey.ts), and only a line the bot answers stops it. Every picture is looked at
// once and dropped (R1); what is kept is what any survey keeps (P1). Logs carry counts only (P2).
import { aimedPicture, canAim } from "@/lib/findAim";
import { currentPlace, placeUnchecked } from "@/lib/placeRoom";
import { acceptSurveyFrame, finishSurvey, type SurveyDeps } from "@/lib/placeSurvey";

/** Where the head looks, in degrees from the bot's front: each picture is about 70 degrees wide, so these cover the range a head turns. */
const LOOK_YAWS_DEG = [0, -60, 60, -110, 110];
/** One try per bot in this long: a room that cannot be learned now is left alone for a while. */
const EVERY_MS = 10 * 60_000;
const MAX_BOTS = 200;

/** A new room needs two looks that agree: the second may come this soon after the first. */
const CONFIRM_AFTER_MS = 60_000;

interface Look { running: boolean; stop: boolean; lastAt: number; confirming?: boolean }
const looks = new Map<string, Look>();

export type RoomLookOutcome = "known" | "new" | "unsure" | "stopped" | "no_picture";

/** True when this bot stands in no known room, or in one read back after a restart and not checked yet, and a look may start now. */
export function roomLookDue(deviceId: string, now = Date.now()): boolean {
  const look = looks.get(deviceId);
  if (look?.running || (look && now - look.lastAt < EVERY_MS)) return false;
  if (!canAim(deviceId)) return false;
  return currentPlace(deviceId) === null || placeUnchecked(deviceId);
}

/** The bot is answering someone: a look in progress ends before its next picture, and what it has is dropped. */
export function stopRoomLook(deviceId: string): void {
  const look = looks.get(deviceId);
  if (look?.running) look.stop = true;
}

/** Takes the pictures and finishes the survey. The caller has checked that a look nobody asked for is allowed for this bot (rule I9). */
export async function lookAroundRoom(deviceId: string, now = Date.now(), deps?: SurveyDeps): Promise<RoomLookOutcome | null> {
  if (!roomLookDue(deviceId, now)) return null;
  if (looks.size >= MAX_BOTS && !looks.has(deviceId)) looks.delete(looks.keys().next().value!);
  const confirming = looks.get(deviceId)?.confirming === true;
  const look: Look = { running: true, stop: false, lastAt: now };
  looks.set(deviceId, look);
  const surveyId = `home-${now.toString(36)}`;
  let sent = 0;
  let outcome: RoomLookOutcome = "no_picture";
  try {
    for (const yawDeg of LOOK_YAWS_DEG) {
      if (look.stop) break;
      const shot = await aimedPicture(deviceId, yawDeg);
      // No picture: the bot is held, lying down, busy with another look, or gone. The rest would fail the same way.
      if (!shot || look.stop) break;
      const frame = await acceptSurveyFrame({ deviceId, surveyId, jpeg: shot.jpeg, yawDeg: shot.pose.yaw_deg, pitchDeg: shot.pose.pitch_deg, light: shot.light ?? "bright" }, deps);
      if (!frame.ok) break;
      sent += 1;
      if (frame.recognized) break;
    }
    if (look.stop) outcome = "stopped";
    else if (sent > 0) {
      const done = await finishSurvey({ deviceId, surveyId, now: new Date().toISOString() });
      outcome = done.ok ? done.verdict : "no_picture";
    }
  } catch { outcome = "no_picture"; } finally { look.running = false; }
  // The first look of a room Home has never seen only proposes it: one more, soon, confirms it. After that the usual wait holds.
  if (outcome === "unsure" && !confirming && currentPlace(deviceId) === null) { look.confirming = true; look.lastAt = now - EVERY_MS + CONFIRM_AFTER_MS; }
  console.info(`[room-look] pictures=${sent} outcome=${outcome}`);
  return outcome;
}

export function __resetRoomLooksForTests(): void { looks.clear(); }
