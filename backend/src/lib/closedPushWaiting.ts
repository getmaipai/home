// CODE-NOTIFY-02: what a phone shows after the empty closed-app push wakes it. The push carries nothing; the service worker asks the hub
// (signed in by the session cookie) which coding alerts of the last 10 minutes this person has not seen, and shows one line per item.
// Every call rechecks the adult role, the opt-in and Code admission. The answer holds a kind, a title and a chat address only: no question
// text, command, file, repository or branch (rule 6a). The title is the session's own name only with "Show session names" on.
import { and, desc, eq, gte, inArray, isNull } from "drizzle-orm";
import { db } from "@/db";
import { codingSessions, notificationDeliveries, webPushDevices } from "@/db/schema";
import { isAdultRole } from "@/lib/audience";
import { pushAllowed } from "@/lib/pushAllowed";
import { mayUse } from "@/lib/filter/pass";
import { codingPausedByAdmin } from "@/lib/codingPause";
import { codingChatAddress } from "@/lib/codingChatAddress";
import { getHouseholdSettingValue, getPersonSettingValue } from "@/lib/settings";
import { CODING_ALERT_TYPES, CODING_PUSH_KEY } from "@/lib/closedPushType";
import type { PersonRow } from "@/types";

export type WaitingKind = "question" | "approval" | "review" | "done" | "failed";
export interface WaitingItem { id: string; kind: WaitingKind; title: string; url: string }

/** The per-person switches (settings/notificationKeys.ts): Coding sessions defaults on, Show session names defaults off. */
export const CODING_NAMES_KEY = "coding.person.closed_push_names";
export const GENERIC_SESSION_TITLE = "A coding session";
export const WAITING_WINDOW_MS = 10 * 60_000;
export const WAITING_MAX = 3;
/** How long a shown alert stays hidden. Longer than the window, so an alert never returns before it ages out. */
export const SEEN_EXPIRY_MS = 15 * 60_000;

const SESSION_OK = /^[A-Za-z0-9_-]+$/;
const ASK_KINDS = new Set<string>(["question", "approval", "review"]);

/** Code is for this person right now: Coding on for the household, not paused, and the person's pass holds it. */
function codeAdmitted(person: PersonRow): boolean {
  if (person.deletedAt || !person.enabled || person.memorializedAt || person.role === "guest") return false;
  return getHouseholdSettingValue("coding.enabled") === true && !codingPausedByAdmin() && mayUse(person, "code");
}

// What each person's phone has already shown, by person and delivery id. Memory only: after a hub restart an alert of the last 10 minutes may show once more.
const seen = new Map<string, Map<string, number>>();
function seenFor(personId: string, now: number): Map<string, number> {
  const mine = seen.get(personId) ?? new Map<string, number>();
  for (const [id, at] of mine) if (now - at > SEEN_EXPIRY_MS) mine.delete(id);
  seen.set(personId, mine);
  return mine;
}
export function __resetClosedPushSeenForTests(): void { seen.clear(); }

function unseenDeliveries(person: PersonRow, now: number) {
  const mine = seenFor(person.id, now);
  return db.select().from(notificationDeliveries)
    .where(and(
      eq(notificationDeliveries.recipientId, person.id), inArray(notificationDeliveries.typeId, [...CODING_ALERT_TYPES]),
      isNull(notificationDeliveries.dismissedAt), gte(notificationDeliveries.createdAt, new Date(now - WAITING_WINDOW_MS).toISOString()),
    ))
    .orderBy(desc(notificationDeliveries.createdAt)).all()
    .filter((row) => !mine.has(row.id));
}

function kindOf(typeId: string, values: Record<string, string> | null): WaitingKind {
  if (typeId === "coding.session_done") return "done";
  if (typeId === "coding.session_failed") return "failed";
  const asked = values?.kind;
  return asked && ASK_KINDS.has(asked) ? (asked as WaitingKind) : "question";
}

/** Up to three unseen coding alerts of the last 10 minutes for this person, or nothing when any gate is closed. */
export function waitingFor(person: PersonRow, nowMs = Date.now()): WaitingItem[] {
  if (!isAdultRole(person.role) || !codeAdmitted(person)) return [];
  const devices = db.select({ id: webPushDevices.id }).from(webPushDevices).where(eq(webPushDevices.personId, person.id)).all().length;
  if (!pushAllowed({ optedIn: true, devices, child: false, guardianAllowed: false })) return [];
  if (getPersonSettingValue(person, CODING_PUSH_KEY) === false) return [];
  const showNames = getPersonSettingValue(person, CODING_NAMES_KEY) === true;
  const items: WaitingItem[] = [];
  for (const row of unseenDeliveries(person, nowMs)) {
    if (items.length >= WAITING_MAX) break;
    let values: Record<string, string> | null = null;
    try { values = row.values ? (JSON.parse(row.values) as Record<string, string>) : null; } catch { values = null; }
    const sessionId = values?.session;
    if (!sessionId || !SESSION_OK.test(sessionId)) continue;
    const session = db.select({ title: codingSessions.title }).from(codingSessions)
      .where(and(eq(codingSessions.id, sessionId), eq(codingSessions.personId, person.id), isNull(codingSessions.deletedAt))).get();
    if (!session) continue;
    items.push({
      id: row.id,
      kind: kindOf(row.typeId, values),
      title: showNames && session.title.trim() !== "" ? session.title.trim().slice(0, 120) : GENERIC_SESSION_TITLE,
      // The session's chat, or the old Code address (which redirects) while it has none. One function, shared with the alert action; it never writes.
      url: codingChatAddress(person.id, sessionId),
    });
  }
  return items;
}

/** The phone showed these alerts: only the named ids, only this person's own coding alerts, are hidden from the next ask. Returns how many were marked. */
export function markWaitingSeen(person: PersonRow, ids: readonly string[], nowMs = Date.now()): number {
  if (ids.length === 0) return 0;
  const mine = seenFor(person.id, nowMs);
  const own = db.select({ id: notificationDeliveries.id }).from(notificationDeliveries)
    .where(and(eq(notificationDeliveries.recipientId, person.id), inArray(notificationDeliveries.typeId, [...CODING_ALERT_TYPES]), inArray(notificationDeliveries.id, [...ids]))).all();
  for (const row of own) mine.set(row.id, nowMs);
  return own.length;
}
