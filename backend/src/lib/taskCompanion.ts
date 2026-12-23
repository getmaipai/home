// COMP-03: which companion a task record carries. The companion active in the turn that made an errand, a scheduled task or a watch
// is kept on the record so its Activity row, task page and notices name it. Only a companion that is on this Home and that this
// person may use is kept; anything else reads as no companion (sender identity only, never voice text).
// The age and household checks are installed by companionsApp at startup, so this module stays out of the persona import cycle.
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { people } from "@/db/schema";
import { LIVE_PERSONA_IDS } from "@/lib/personaIds";
import type { PersonRow } from "@/types";

type MayUse = (person: PersonRow, companionId: string) => boolean;
let mayUse: MayUse = () => true;

export function registerTaskCompanionCheck(next: MayUse): void {
  mayUse = next;
}

export function carriedCompanionId(personId: string, companionId: string | null | undefined): string | null {
  if (!companionId || !LIVE_PERSONA_IDS.has(companionId)) return null;
  const person = db.select().from(people).where(eq(people.id, personId)).get();
  return person && mayUse(person as PersonRow, companionId) ? companionId : null;
}
