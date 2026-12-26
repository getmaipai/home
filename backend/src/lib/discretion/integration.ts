// The seams where the existing memory store meets the discretion gate. Everything here is off unless the household
// setting `discretion.enabled` is true: off means the existing paths behave exactly as before.
import { eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { memoryRecords } from "@/db/schema";
import { getHouseholdSettingValue } from "@/lib/settings";
import { isHeld } from "./gate";
import { assertKeepable } from "./neverKept";
import { listHits } from "./topics";
import { markNewHeld } from "./fade";
import { prejudgeMemory } from "./prejudge";
import { trackBackgroundWork } from "@/lib/backgroundWork";
import { DISCRETION_ENABLED_KEY } from "@/settings/discretionKeys";
import type { SourceKind } from "./types";

export const NEVER_KEPT_MESSAGE = "That is something I never keep, such as a password, a code or a card number, so nothing was saved. If it matters, put it in a password manager.";

export function discretionOn(): boolean {
  return getHouseholdSettingValue(DISCRETION_ENABLED_KEY) === true;
}

/** Write time: the never-kept list. Returns the refusal message, or null when the text may be kept. */
export function guardWrite(text: string, sourceKind: SourceKind | null | undefined): string | null {
  if (!discretionOn()) return null;
  const r = assertKeepable(text, sourceKind ?? "told");
  return r.keepable ? null : NEVER_KEPT_MESSAGE;
}

interface HeldRow { discretion: boolean | null; sourceKind: string | null; releaseAt: string | null }

/** Read time: a held record is never recalled for any listener or surface; the owner reads it only in the signed-in log. */
export function isHeldRecord(row: HeldRow, now = new Date()): boolean {
  if (!discretionOn()) return false;
  if (row.discretion == null && row.sourceKind == null) return false; // written before discretion existed
  return isHeld(
    { text: "", sourceKind: (row.sourceKind ?? "told") as SourceKind, discretion: row.discretion, releaseAt: row.releaseAt },
    { listeners: [] }, "volunteer", { now },
  );
}

/** After a record is written: the source kind and the list floor are set at once; a witnessed, overheard, inferred or screen item is held until judged. */
export function labelOnWrite(id: string, input: { text: string; sourceKind?: SourceKind | null; person?: string | null }): void {
  if (!discretionOn() || !input.sourceKind) return;
  const hits = listHits(input.text, input.sourceKind);
  const forced = hits.some((h) => h.default === "discretion");
  const unjudged = input.sourceKind !== "told";
  db.update(memoryRecords).set({
    sourceKind: input.sourceKind,
    discretionOwner: input.person ?? null,
    discretion: forced || unjudged ? true : null,
    discretionTopics: hits.length ? JSON.stringify(hits.map((h) => h.id)) : null,
    labelSource: forced ? "list" : null,
  }).where(eq(memoryRecords.id, id)).run();
  if (forced || unjudged) markNewHeld(id);
  // The judge sets the real label in the background; nothing waits on it, and until it finishes a non-told item stays held.
  void trackBackgroundWork(prejudgeMemory(id));
}

/** A SQL condition that leaves held records out of a read that feeds speech, a model's context or a notice. Undefined when discretion is off, which `and()` ignores. */
export function notHeldSql() {
  if (!discretionOn()) return undefined;
  return sql`NOT (${memoryRecords.discretion} = 1 OR (${memoryRecords.discretion} IS NULL AND ${memoryRecords.sourceKind} IS NOT NULL AND ${memoryRecords.sourceKind} != 'told'))`;
}
