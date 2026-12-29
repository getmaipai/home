// COMP-14: a brief or urgent notice is said aloud by the person's own companion on the speaker-capable device that person
// used last. One delivery path: the existing `announce` device command (what the robot already speaks), called from
// notifications.ts after the notice is stored, so a failure here can never lose the notice.
import { isAdultBand } from "@/lib/audience";
import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { devices } from "@/db/schema";
import { speakerAgeBand } from "@/lib/ageBand";
import { issueDeviceCommand } from "@/lib/deviceCommands";
import { notificationCompanionFor } from "@/lib/notificationCompanion";
import { quietHours, registerNoticeSpeaker } from "@/lib/notifications";
import type { NotificationType } from "@/lib/notificationTypes";
import { callInProgress, mediaPlaying } from "@/lib/sceneAutoStates";
import { evaluateSafety } from "@/lib/safety";
import { isMinorContentCandidate } from "@/lib/minorContentCheck";
import { getSettingValueForPerson } from "@/lib/settings";
import { turnActiveWithin } from "@/lib/turnActivity";
import { companionOwnVoice, voiceForSpeech } from "@/lib/voiceForSpeech";
import type { PersonRow } from "@/types";

export const READ_ALOUD_KEY = "notifications.read_aloud";
export const READ_ALOUD_MAX_WORDS = 25;
export const READ_ALOUD_PER_WINDOW = 3;
export const READ_ALOUD_WINDOW_MS = 10 * 60_000;
const MID_TURN_MS = 5_000;
const GENERIC_LINE = "You have a new notice.";

export type ReadAloudResult = "spoken" | "off" | "not_urgent" | "quiet_hours" | "mid_turn" | "no_device" | "busy" | "rate_cap" | "unsafe" | "failed";
export type NoticeSpeaker = (call: { deviceId: string; text: string; voiceId: string; urgent: boolean }) => void;

const defaultSpeaker: NoticeSpeaker = ({ deviceId, text, urgent }) => {
  void import("@/lib/proactive/propose").then(({ propose }) => propose({ deviceId, label: "Notice", plain: text, verbatim: true, urgent, item: { source: urgent ? "notice.read_aloud_urgent" : "notice.read_aloud", fingerprint: `${deviceId}|${new Bun.CryptoHasher("sha1").update(text).digest("hex").slice(0, 16)}`, stateKey: "first", expiresAt: Date.now() + 10 * 60_000 } })).catch(() => undefined);
};
let speaker: NoticeSpeaker = defaultSpeaker;
const spokenAt = new Map<string, number[]>();

export function __setNoticeSpeakerForTests(next: NoticeSpeaker | null): void { speaker = next ?? defaultSpeaker; spokenAt.clear(); }

/** The notice line as it is said: no links, one short line, at most 25 words. */
export function readAloudText(raw: string): string {
  const plain = raw.replace(/\bhttps?:\/\/\S+|\bwww\.\S+/gi, " ").replace(/\s+/g, " ").trim();
  const words = plain.split(" ").filter(Boolean);
  if (words.length <= READ_ALOUD_MAX_WORDS) return words.join(" ");
  return `${words.slice(0, READ_ALOUD_MAX_WORDS).join(" ").replace(/[,;:\-]+$/, "")}...`;
}

/** The recipient's most recently active speaker-capable device. Only devices paired under this person are looked at. */
export function nearestSpeakerDevice(personId: string): { id: string; kind: string } | null {
  const rows = db.select().from(devices).where(eq(devices.personId, personId)).all()
    .filter((row) => row.lastSeenAt && (row.kind === "robot" || (JSON.parse(row.capabilities) as string[]).includes("speaker")))
    .sort((a, b) => Date.parse(b.lastSeenAt!) - Date.parse(a.lastSeenAt!));
  return rows[0] ? { id: rows[0].id, kind: rows[0].kind } : null;
}

export function readAloudNotice(type: NotificationType, recipient: PersonRow, line: string, now: Date): ReadAloudResult {
  try {
    const mode = getSettingValueForPerson(recipient.id, READ_ALOUD_KEY);
    if (mode !== "urgent" && mode !== "all-brief") return "off";
    const urgent = type.level === "immediate" || type.level === "time_sensitive";
    if (mode === "urgent" && !urgent) return "not_urgent";
    if (quietHours(recipient, now).active) return "quiet_hours";
    if (turnActiveWithin(MID_TURN_MS)) return "mid_turn";
    const device = nearestSpeakerDevice(recipient.id);
    if (!device) return "no_device";
    if (callInProgress(device.id) || mediaPlaying(device.id, now.getTime())) return "busy";
    const recent = (spokenAt.get(recipient.id) ?? []).filter((at) => at > now.getTime() - READ_ALOUD_WINDOW_MS);
    spokenAt.set(recipient.id, recent);
    if (recent.length >= READ_ALOUD_PER_WINDOW) return "rate_cap";
    const band = speakerAgeBand(recipient, now);
    const said = type.privacy === true ? GENERIC_LINE : readAloudText(line) || GENERIC_LINE;
    // This caller answers at once, so it cannot ask the judge: a line that would need it is announced, not read. The words stay in the bell.
    const text = isAdultBand(band) && isMinorContentCandidate(said) ? GENERIC_LINE : said;
    if (evaluateSafety(text, band, "reply").flagged) return "unsafe";
    const companion = notificationCompanionFor(recipient);
    const voiceId = voiceForSpeech({ actor: recipient, deviceId: device.id, companionVoice: companion ? companionOwnVoice(companion.id) : undefined });
    speaker({ deviceId: device.id, text, voiceId, urgent });
    spokenAt.set(recipient.id, [...recent, now.getTime()]);
    return "spoken";
  } catch (error) {
    console.warn(`[notifications] read aloud failed: ${(error as Error).message}`);
    return "failed";
  }
}

/** Startup hook: notifications call the speaker through this registration. */
export function registerNoticeReadAloud(): void { registerNoticeSpeaker(readAloudNotice); }
