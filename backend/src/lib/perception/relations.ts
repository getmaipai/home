// PM-R1: a heard introduction like "this is my sister Sam" says two things - what to call the person and who they are to the speaker. This is
// the second half: one stated, person-scoped relationship per heard relation word, stored through lib/entities.ts and lib/relationships.ts so
// the edge carries its provenance (who said it) and stays visible only to that person until an adult confirms it for the household.
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { people } from "@/db/schema";
import { createEntity } from "@/lib/entities";
import { createRelationship, findRelationship } from "@/lib/relationships";
import { relationshipTypes } from "@maipai/spec/records/ts/validate.js";

/** How one relation word becomes an edge, always running from the speaker to the person named: "my mom" is the speaker child_of her, and the
 * spec stores the parent_of inverse beside it. `parentFirst` is kept false everywhere; it is only here so a future word can flip a direction. */
interface RelationEdge {
  type: string;
  parentFirst: boolean;
}

const RELATION_EDGES: Record<string, RelationEdge> = {
  sister: { type: "sibling_of", parentFirst: false },
  brother: { type: "sibling_of", parentFirst: false },
  friend: { type: "friend_of", parentFirst: false },
  mom: { type: "child_of", parentFirst: false },
  mum: { type: "child_of", parentFirst: false },
  dad: { type: "child_of", parentFirst: false },
  aunt: { type: "relative_of", parentFirst: false },
  uncle: { type: "relative_of", parentFirst: false },
  cousin: { type: "relative_of", parentFirst: false },
  grandma: { type: "relative_of", parentFirst: false },
  grandpa: { type: "relative_of", parentFirst: false },
};

/** The person entity behind an account person id, created on first sight. A household member has at most one live entity, so this is
 * find-or-create rather than a new row every time. */
function personEntity(personId: string, actor: { id: string; role?: string }): { ok: true; id: string } | { ok: false; reason: string } {
  const person = db.select({ displayName: people.displayName }).from(people).where(eq(people.id, personId)).get();
  if (!person) return { ok: false, reason: "no such person" };
  const created = createEntity(actor, { kind: "person", name: person.displayName, account_person_id: personId });
  if (!created.ok || !created.value) return { ok: false, reason: created.error ?? "could not create the person entity" };
  return { ok: true, id: created.value.id };
}

/** Store one heard relation as a stated relationship between the speaker and the person they named. Returns ok true when the edge already
 * existed, so saying it twice stores nothing new. */
export function recordSpokenRelation(input: { speaker: { id: string; role?: string }; named: { id: string }; relation: string }): { ok: true } | { ok: false; reason: string } {
  const word = input.relation.trim().toLowerCase();
  const edge = RELATION_EDGES[word];
  if (!edge) return { ok: false, reason: "no type" };
  if (!relationshipTypes().some((type) => type.id === edge.type)) return { ok: false, reason: "no type" };

  const speaker = personEntity(input.speaker.id, { id: input.speaker.id, role: input.speaker.role });
  if (!speaker.ok) return speaker;
  const named = personEntity(input.named.id, { id: input.speaker.id, role: input.speaker.role });
  if (!named.ok) return named;

  const fromId = edge.parentFirst ? named.id : speaker.id;
  const toId = edge.parentFirst ? speaker.id : named.id;

  // Never overwrite an existing edge of the same type between the same pair: the first statement stands.
  if (findRelationship({ id: input.speaker.id }, fromId, toId, edge.type)) return { ok: true };

  const created = createRelationship({ id: input.speaker.id }, {
    type: edge.type,
    from_id: fromId,
    to_id: toId,
    source: "stated",
    stated_by_person_id: input.speaker.id,
    scope: "person",
    person: input.speaker.id,
    // The word the speaker used, kept so a recall can say "your sister" and not only "your sibling".
    called: word,
  });
  if (!created.ok) return { ok: false, reason: created.error ?? "could not store the relationship" };
  return { ok: true };
}