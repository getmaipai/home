// PM-R4: a spoken correction ("No, I like pizza, not pasta.", "Actually I work nights") replaces the fact the robot heard before. The old row is
// retired through lib/memory.ts's supersede(), never deleted, and keeps its heard provenance. Pure decision logic, library only.
import { and, eq, isNull, like } from "drizzle-orm";
import { db } from "@/db";
import { memoryRecords, people } from "@/db/schema";
import { remember, supersede } from "@/lib/memory";
import { MIN_SPEAKER_CONFIDENCE } from "@/lib/perception/personMemory";
import type { PersonRow } from "@/types";

/** Same lasting-line shape heardFact.ts admits, used here to tell a correction apart from chatter after the "no," prefix. */
const LASTING = /^(i (am|like|love|hate|work|prefer|live|always|usually|never|have)\b|i'm (a|an|allergic|vegetarian|vegan)\b|my [a-z]+( [a-z]+)? (is|are)\b)/i;

/** Provenance namespace personMemory.ts writes every heard fact under. */
const HEARD_SOURCE = "perception:heard";

/** A heard fact's own standing importance, same number personMemory.ts stamps on plain writes. */
const HEARD_IMPORTANCE = 0.6;

/** Splits one spoken correction into what is true now and what was said before. `wrong` is null when the line names no rejected thing. */
export function parseCorrection(text: string): { right: string; wrong: string | null } | null {
  const line = text.trim();
  let body = line;
  let wrong: string | null = null;
  if (/^no[,\s]/i.test(body)) {
    body = body.replace(/^no[,\s]+/i, "");
    const split = body.split(/\bnot\b/i);
    if (split.length > 1) {
      wrong = split.slice(1).join(" ").replace(/[.!?]+$/, "").trim();
      body = split[0]!.trim();
    }
  } else if (/^actually\b/i.test(body)) {
    body = body.replace(/^actually\b[, ]*/i, "").trim();
  } else {
    return null;
  }
  // Drop trailing filler so the kept line ends clean: "I like pizza, ." becomes "I like pizza".
  const right = body.replace(/[,\s]+$/, "").trim();
  if (!right || !LASTING.test(right)) return null;
  return { right, wrong };
}

/** The first verb phrase a lasting line opens with ("I like", "I work", "I live"), lowercased, for matching an old heard row about the same topic. */
function firstVerbPhrase(text: string): string | null {
  const m = /^(i(?:'m)?\s+\w+)/i.exec(text.trim());
  return m ? m[1]!.toLowerCase() : null;
}

/** Retires the heard fact a correction replaces and writes the corrected line in its place. Returns whether a correction happened; when nothing
 * matched, the line is kept as a plain heard fact instead. */
export function correctHeardFact(
  speaker: { personId: string | null; confidence: number } | null,
  companion: string | null,
  fact: { text: string; at: string },
): { corrected: boolean } {
  if (!speaker) return { corrected: false };
  // Number.isFinite rather than a bare comparison because every NaN comparison is false: an absent score would otherwise sail past the floor.
  if (!Number.isFinite(speaker.confidence) || speaker.confidence < MIN_SPEAKER_CONFIDENCE) return { corrected: false };
  if (!speaker.personId) return { corrected: false };
  const actor = db.select().from(people).where(and(eq(people.id, speaker.personId), isNull(people.deletedAt))).get() as PersonRow | undefined;
  if (!actor) return { corrected: false };

  const parsed = parseCorrection(fact.text);
  if (!parsed) return { corrected: false };
  const { right, wrong } = parsed;

  const heardRows = db
    .select()
    .from(memoryRecords)
    .where(
      and(
        eq(memoryRecords.status, "active"),
        eq(memoryRecords.scope, "person"),
        eq(memoryRecords.person, actor.id),
        like(memoryRecords.source, `${HEARD_SOURCE}:%`),
      ),
    )
    .all();

  let old: (typeof heardRows)[number] | undefined;
  if (wrong) {
    const needle = wrong.toLowerCase();
    old = heardRows.find((row) => row.text.toLowerCase().includes(needle));
  } else {
    const phrase = firstVerbPhrase(right);
    if (phrase) old = heardRows.find((row) => row.text.toLowerCase().startsWith(phrase));
  }

  if (!old) {
    // Nothing to retire: keep the corrected line as a plain heard fact, same shape rememberForSpeaker writes.
    remember(actor, {
      text: right,
      record_kind: "memory",
      category: "fact",
      tier: "durable",
      scope: "person",
      person: actor.id,
      companion_id: companion,
      source: `${HEARD_SOURCE}:${actor.id}`,
      importance: HEARD_IMPORTANCE,
      fact_confidence: speaker.confidence,
      created_by: actor.id,
      valid_from: fact.at,
    });
    return { corrected: false };
  }

  const result = supersede(actor, old.id, {
    text: right,
    category: old.category,
    tier: old.tier,
    importance: HEARD_IMPORTANCE,
    source: `${HEARD_SOURCE}:${actor.id}`,
    fact_confidence: speaker.confidence,
    valid_from: fact.at,
  });
  return { corrected: result.ok };
}