import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { unattendedUsage } from "@/db/schema";
import { getHouseholdSettingValue } from "@/lib/settings";
import { addSpend, overSpendCap, type Spend } from "@/lib/spendCap";
import { nextHlc } from "@/lib/hlc";
import { randomSuffix } from "@/lib/id";
import { validTimeZone } from "@/lib/wallClock";
import { hubTimeZone } from "@/lib/news/dayParts";

export const UNATTENDED_LIMIT_LINE = "Today's limit for background work is used up. It can start again tomorrow.";
export const UNATTENDED_CAP_KEYS = { modelCalls: "unattended.model_calls", minutes: "unattended.minutes", pages: "unattended.pages" } as const;
export function usageDay(now = new Date(), zone = householdZone()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}
function householdZone(): string {
  const value = getHouseholdSettingValue("time.time_zone");
  return validTimeZone(value) ? value : hubTimeZone();
}
function usedToday(personId: string, now: Date, zone: string): Spend {
  const row = db.select().from(unattendedUsage).where(and(eq(unattendedUsage.personId, personId), eq(unattendedUsage.day, usageDay(now, zone)))).get();
  return { modelCalls: row?.modelCalls ?? 0, minutes: row?.minutes ?? 0, pages: row?.pages ?? 0 };
}
function capFor(personId: string): Spend {
  const result = { modelCalls: 60, minutes: 60, pages: 100 };
  for (const [field, key] of Object.entries(UNATTENDED_CAP_KEYS) as [keyof Spend, string][]) {
    const value = getHouseholdSettingValue(key);
    if (typeof value === "number" && Number.isFinite(value) && value >= 0) result[field] = value;
  }
  void personId;
  return result;
}
export function capReached(personId: string, cap = capFor(personId), now = new Date(), zone = householdZone()): boolean {
  return overSpendCap(usedToday(personId, now, zone), cap).length > 0;
}
export function recordSpend(personId: string, spend: Partial<Spend>, now = new Date(), zone = householdZone()): Spend {
  const day = usageDay(now, zone);
  const old = db.select().from(unattendedUsage).where(and(eq(unattendedUsage.personId, personId), eq(unattendedUsage.day, day))).get();
  const next = addSpend(old ? { modelCalls: old.modelCalls, minutes: old.minutes, pages: old.pages } : { modelCalls: 0, minutes: 0, pages: 0 }, spend);
  const stamp = now.toISOString();
  if (old) db.update(unattendedUsage).set({ modelCalls: next.modelCalls, minutes: next.minutes, pages: next.pages, updatedAt: stamp, hlc: nextHlc() }).where(eq(unattendedUsage.id, old.id)).run();
  else db.insert(unattendedUsage).values({ id: `uuse-${randomSuffix(10)}`, personId, day, ...next, createdAt: stamp, updatedAt: stamp, provenance: "home", hlc: nextHlc() }).run();
  return next;
}
