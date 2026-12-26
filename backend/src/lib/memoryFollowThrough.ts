// MEM-09: one gentle follow-through a day, in the companion's voice. An adult who turned it on gets at most one short
// notice about the oldest commitment of their own that is still open. It reuses the notice path (names the companion,
// holds nothing of its own), the open-loop commitments and MEM-03's health and money words. No model writes the line.
import { and, eq, gte, isNull } from "drizzle-orm";
import { db } from "@/db";
import { notHeldSql } from "@/lib/discretion/integration";
import { conversationTurns, memoryRecords, notificationDeliveries, people } from "@/db/schema";
import { assistantNameFor } from "@/lib/assistantName";
import { audienceBand, isAdultBand, isAdultRole } from "@/lib/audience";
import { isHealthFact } from "@/lib/memoryJudge";
import { riskyTextReason } from "@/lib/memoryReview";
import { notificationCompanionFor } from "@/lib/notificationCompanion";
import { quietHours, trigger } from "@/lib/notifications";
import { localDayKey, hubTimeZone } from "@/lib/news/dayParts";
import { getSettingValueForPerson, setValue } from "@/lib/settings";
import { FOLLOW_THROUGH_KEY, FOLLOW_THROUGH_MUTED_KEY } from "@/settings/followThroughKeys";
import { UNPROMPTED_DIAL_KEY } from "@/settings/unpromptedKeys";
import type { PersonRow } from "@/types";

export const FOLLOW_THROUGH_TYPE = "memory.follow_through";
export const FOLLOW_THROUGH_REPEAT_DAYS = 7;
const DAY_MS = 86_400_000;

export type FollowThroughResult = "sent" | "off" | "not_adult" | "quiet_hours" | "chatted_today" | "already_today" | "nothing_to_ask";

export function followThroughOn(person: PersonRow): boolean {
  return getSettingValueForPerson(person.id, FOLLOW_THROUGH_KEY) === true;
}

/** "Sage plans to call the dentist" becomes "you planned to call the dentist". Null when the text is not in the stored shape. */
function thingFrom(text: string, displayName: string): string | null {
  const prefix = `${displayName} plans to `;
  if (!text.startsWith(prefix)) return null;
  const what = text.slice(prefix.length).trim();
  return what ? `you planned to ${what}` : null;
}

function mentionsAnotherPerson(text: string, selfId: string): boolean {
  const lower = text.toLowerCase();
  return db.select({ id: people.id, displayName: people.displayName, nickname: people.nickname }).from(people).where(isNull(people.deletedAt)).all()
    .filter((other) => other.id !== selfId)
    .some((other) => [other.displayName, other.nickname].some((name) => name && name.trim().length > 1 && new RegExp(`\\b${name.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i").test(lower)));
}

function mutedItems(personId: string): string[] {
  const raw = getSettingValueForPerson(personId, FOLLOW_THROUGH_MUTED_KEY);
  return typeof raw === "string" ? raw.split(/\s+/).filter(Boolean) : [];
}

function recentlyAsked(personId: string, now: Date): Set<string> {
  const since = new Date(now.getTime() - FOLLOW_THROUGH_REPEAT_DAYS * DAY_MS).toISOString();
  const ids = new Set<string>();
  for (const row of db.select({ memoryIds: notificationDeliveries.memoryIds }).from(notificationDeliveries)
    .where(and(eq(notificationDeliveries.recipientId, personId), eq(notificationDeliveries.typeId, FOLLOW_THROUGH_TYPE), gte(notificationDeliveries.createdAt, since))).all()) {
    for (const id of row.memoryIds ? (JSON.parse(row.memoryIds) as string[]) : []) ids.add(id);
  }
  return ids;
}

/** The oldest of the person's own open commitments that is safe to ask about, or null. */
export function pickFollowThroughItem(person: PersonRow, now: Date): { id: string; thing: string } | null {
  const skip = recentlyAsked(person.id, now);
  for (const id of mutedItems(person.id)) skip.add(id);
  const rows = db.select({ id: memoryRecords.id, text: memoryRecords.text, dueAt: memoryRecords.dueAt, createdAt: memoryRecords.createdAt, scope: memoryRecords.scope, sensitive: memoryRecords.sensitive }).from(memoryRecords)
    .where(and(eq(memoryRecords.person, person.id), eq(memoryRecords.category, "commitment"), eq(memoryRecords.status, "active"), isNull(memoryRecords.deletedAt), notHeldSql())).all()
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  for (const row of rows) {
    if (skip.has(row.id) || row.scope !== "person" || row.sensitive) continue;
    if (row.dueAt && new Date(row.dueAt) > now) continue; // a dated one ahead is already the reminder's and the morning note's
    const thing = thingFrom(row.text, person.displayName);
    if (!thing || riskyTextReason(row.text, isHealthFact) || mentionsAnotherPerson(row.text, person.id)) continue;
    return { id: row.id, thing };
  }
  return null;
}

function zoneOf(person: PersonRow): string {
  const zone = getSettingValueForPerson(person.id, "time.time_zone");
  return typeof zone === "string" && zone ? zone : hubTimeZone();
}

function chattedToday(person: PersonRow, now: Date): boolean {
  const zone = zoneOf(person), today = localDayKey(now, zone);
  const since = new Date(now.getTime() - 2 * DAY_MS).toISOString();
  return db.select({ createdAt: conversationTurns.createdAt }).from(conversationTurns)
    .where(and(eq(conversationTurns.personId, person.id), gte(conversationTurns.createdAt, since))).all()
    .some((turn) => localDayKey(new Date(turn.createdAt), zone) === today);
}

function noticeToday(person: PersonRow, now: Date): boolean {
  const zone = zoneOf(person), today = localDayKey(now, zone);
  const since = new Date(now.getTime() - 2 * DAY_MS).toISOString();
  return db.select({ createdAt: notificationDeliveries.createdAt }).from(notificationDeliveries)
    .where(and(eq(notificationDeliveries.recipientId, person.id), eq(notificationDeliveries.typeId, FOLLOW_THROUGH_TYPE), gte(notificationDeliveries.createdAt, since))).all()
    .some((row) => localDayKey(new Date(row.createdAt), zone) === today);
}

/** Send this person's one follow-through for the day, or say why not. */
export async function sendFollowThrough(person: PersonRow, now = new Date()): Promise<FollowThroughResult> {
  if (!followThroughOn(person)) return "off";
  if (!isAdultRole(person.role) || !isAdultBand(audienceBand(person))) return "not_adult";
  if (getSettingValueForPerson(person.id, UNPROMPTED_DIAL_KEY) === "off") return "off";
  if (quietHours(person, now).active) return "quiet_hours";
  if (noticeToday(person, now)) return "already_today";
  if (chattedToday(person, now)) return "chatted_today";
  const item = pickFollowThroughItem(person, now);
  if (!item) return "nothing_to_ask";
  const typed = assistantNameFor(person.id);
  // A typed name is already put in front of the line by the notice path; otherwise the companion introduces itself.
  const name = typed ?? notificationCompanionFor(person)?.display_name ?? null;
  const lead = !typed && name ? `${name} here. ` : "";
  await trigger(FOLLOW_THROUGH_TYPE, { lead, thing: item.thing }, { personId: person.id, memoryIds: [item.id] });
  return "sent";
}

/** The "Turn these off" action: flips the person's own switch, nothing else. */
export function turnOffFollowThrough(person: PersonRow): boolean {
  return setValue(person, `person:${person.id}`, FOLLOW_THROUGH_KEY, false).ok;
}

/** The daily job: every adult who switched it on. Returns how many notices were sent. */
export async function runFollowThroughSweep(now = new Date()): Promise<number> {
  let sent = 0;
  for (const person of db.select().from(people).where(isNull(people.deletedAt)).all() as PersonRow[]) {
    try { if (await sendFollowThrough(person, now) === "sent") sent++; } catch (error) { console.warn(`[follow-through] ${(error as Error).message}`); }
  }
  return sent;
}

/** "Stop asking me about that": the item one of the person's own follow-up notices was about is never asked about again. */
export function muteFollowThroughItem(person: PersonRow, notificationId: string): { ok: true } | { ok: false; status: 404 | 400; error: string } {
  const row = db.select({ memoryIds: notificationDeliveries.memoryIds }).from(notificationDeliveries)
    .where(and(eq(notificationDeliveries.id, notificationId), eq(notificationDeliveries.recipientId, person.id), eq(notificationDeliveries.typeId, FOLLOW_THROUGH_TYPE))).get();
  if (!row) return { ok: false, status: 404, error: "That notice is not there any more. Refresh the page and try again." };
  const ids = row.memoryIds ? (JSON.parse(row.memoryIds) as string[]) : [];
  if (!ids.length) return { ok: false, status: 400, error: "This notice does not say what it was about. Turn these off in Settings instead." };
  const next = [...new Set([...mutedItems(person.id), ...ids])].slice(-200);
  return setValue(person, `person:${person.id}`, FOLLOW_THROUGH_MUTED_KEY, next.join(" ")).ok
    ? { ok: true }
    : { ok: false, status: 400, error: "That could not be saved. Turn these off in Settings instead." };
}
