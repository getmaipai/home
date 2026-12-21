import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { settingsValues } from "@/db/schema";

const DECLINES_KEY = "approvals.stop_asking_declines";
export function declinedOfferAt(personId: string, action: string): string | null {
  const row = db.select({ value: settingsValues.value }).from(settingsValues).where(and(eq(settingsValues.scope, `person:${personId}`), eq(settingsValues.key, DECLINES_KEY))).get();
  try { const values = JSON.parse(row?.value ?? "{}"); return typeof values[`${action}`] === "string" ? values[action] : null; } catch { return null; }
}
export function declineOffer(personId: string, action: string, at = new Date().toISOString()): void {
  const row = db.select({ value: settingsValues.value }).from(settingsValues).where(and(eq(settingsValues.scope, `person:${personId}`), eq(settingsValues.key, DECLINES_KEY))).get();
  let values: Record<string, string> = {};
  try { const parsed = JSON.parse(row?.value ?? "{}"); if (parsed && typeof parsed === "object") values = parsed; } catch { /* reset invalid stored state */ }
  values[action] = at;
  db.insert(settingsValues).values({ scope: `person:${personId}`, key: DECLINES_KEY, value: JSON.stringify(values), hlc: "0", source: "home", updatedAt: at }).onConflictDoUpdate({ target: [settingsValues.scope, settingsValues.key], set: { value: JSON.stringify(values), updatedAt: at } }).run();
}
