// FEEL-6: one budget for speaking first. A robot offer, a spoken notice and an attentive "addressed" speak
// all draw on the same per-person hourly count (the `robot.initiative.max_offers_per_hour` setting), so a
// person is not talked at three ways in one hour. Offers are counted from their own table (a sent offer is
// already a row), the other two are noted here. Alarms and safety alerts never draw on it and are never held by it.
import { and, eq, isNotNull } from "drizzle-orm";
import { db } from "@/db";
import { robotOffers } from "@/db/schema";
import { getHouseholdSettingValue } from "@/lib/settings";

const HOUR_MS = 60 * 60_000;
const DEFAULT_PER_HOUR = 3;
const noted = new Map<string, number[]>();

/** Notification types that ring whatever the budget says: alarms, the care and sound sensors, a child-safety alert. */
export const BYPASS_NOTIFICATION_TYPES: ReadonlySet<string> = new Set(["alarm.due", "timer.done", "house.sound_event_alarm", "house.care_sensor", "safety.flagged_turn", "child.worrying_conversation"]);

export function unpromptedLimit(): number {
  const value = Number(getHouseholdSettingValue("robot.initiative.max_offers_per_hour") ?? DEFAULT_PER_HOUR);
  return Number.isFinite(value) ? value : DEFAULT_PER_HOUR;
}

export function unpromptedCount(personId: string, nowMs: number = Date.now()): number {
  const since = nowMs - HOUR_MS;
  const recent = (noted.get(personId) ?? []).filter((at) => at > since);
  noted.set(personId, recent);
  const offers = db.select({ sentAt: robotOffers.sentAt }).from(robotOffers)
    .where(and(eq(robotOffers.personId, personId), isNotNull(robotOffers.sentAt))).all()
    .filter((row) => Date.parse(row.sentAt!) >= since).length;
  return recent.length + offers;
}

export function unpromptedSpent(personId: string, nowMs: number = Date.now()): boolean {
  return unpromptedCount(personId, nowMs) >= unpromptedLimit();
}

/** A spoken notice or an attentive speak went out to this person just now. */
export function noteUnprompted(personId: string, nowMs: number = Date.now()): void {
  noted.set(personId, [...(noted.get(personId) ?? []), nowMs]);
}

export function __resetUnpromptedForTests(): void { noted.clear(); }
