// PERCEPT-52: a fact heard from a named household person goes into that person's own memory. Pure decision logic, library only, no caller yet.
// Before anything calls this the following must be settled: which surface reports who spoke and with what confidence, whether a second hand-off
// (a robot hearing the same sentence) should re-write the record or leave it alone, and how a wrong attribution gets corrected once the person
// notices it. Naming opens nothing: a person is only reached when the speaker is both known and confident enough to be trusted with their own
// memory. Writing itself is lib/memory.ts's remember() and nothing else, so the store's own dedupe, child and safety gates stay exactly as they are.
import { and, eq, isNull } from "drizzle-orm";
import { db } from "@/db";
import { people } from "@/db/schema";
import { remember } from "@/lib/memory";
import type { PersonRow } from "@/types";

/** Speaker confidence at or above which a heard fact is written to that person's own memory. Unmeasured: picked against lib/thingMemory.ts's
 * THING_MATCH_THRESHOLD scale rather than any observed attribution accuracy, since no capture surface reports real speaker confidence here yet. */
export const MIN_SPEAKER_CONFIDENCE = 0.8;

/** Provenance for every record written here, in the same namespaced free-text shape lib/legacyImport.ts's `import:legacy:memory:<id>` uses:
 * says plainly that the words were overheard rather than typed, and names whose voice they were. */
const HEARD_SOURCE = "perception:heard";

/** A heard fact's own standing importance. Halfway between lib/impressionTool.ts's passing impression (0.5) and MEM-AUDIT-02's instruction floor
 * (0.8): worth recalling about the person who said it, but not a rule they handed the assistant. */
const HEARD_IMPORTANCE = 0.6;

/** Writes one heard fact to the speaker's own memory, and returns nothing but whether a write happened - never anyone's memories.
 *
 * Stricter than the backlog's quarantine on purpose: below MIN_SPEAKER_CONFIDENCE, with no confidence at all, or for a person who is unknown or
 * deleted, NOTHING is written rather than parked for later review, because an unattributed fact has nowhere to be reviewed toward. remember()'s own
 * gates still run underneath, so a record that fails them counts as not written too. */
export function rememberForSpeaker(
  speaker: { personId: string | null; confidence: number } | null,
  /** PERCEPT-62: the companion of the bot that heard it; only that companion reads the fact back. */
  companion: string | null,
  fact: { text: string; at: string },
): { written: boolean } {
  if (!speaker) return { written: false };
  // Number.isFinite rather than a bare comparison because every NaN comparison is false: an absent score would otherwise sail past the floor.
  if (!Number.isFinite(speaker.confidence) || speaker.confidence < MIN_SPEAKER_CONFIDENCE) return { written: false };
  if (!speaker.personId) return { written: false };
  const actor = db.select().from(people).where(and(eq(people.id, speaker.personId), isNull(people.deletedAt))).get() as PersonRow | undefined;
  if (!actor) return { written: false };
  const result = remember(actor, {
    text: fact.text,
    record_kind: "memory",
    // Same category list lib/memoryJudge.ts validates against; durable rather than episodic because a fact someone stated about their own
    // routine is a standing fact, the same reasoning that keeps health and legal facts from decaying for lack of recall.
    category: "fact",
    tier: "durable",
    // Person scope keyed to the speaker's own id: the shape memoryJudge already writes when a fact belongs to the speaker, and the one that lets
    // remember()'s canWritePersonMemory() gate pass on actor.id === person. Scope "self" is reserved for the companion's own memory of itself and
    // its gate admits only owner or admin, which would drop every heard fact from an adult who is not an admin.
    scope: "person",
    person: actor.id,
    companion_id: companion,
    source: `${HEARD_SOURCE}:${actor.id}`,
    importance: HEARD_IMPORTANCE,
    fact_confidence: speaker.confidence,
    created_by: actor.id,
    valid_from: fact.at,
  });
  return { written: result.ok };
}