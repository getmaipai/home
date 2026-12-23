// MEM-10: a companion does not volunteer a household member's name or
// facts until the person brings them up. The gate lives in recall
// assembly (nodes/context.ts calls it before a memory or an earlier chat snippet becomes a
// prompt line), never in a prompt sentence.
//
// A record is about another member when its subject is the person entity
// of someone other than the speaker (or an entity named like one), or,
// with no subject, its text names such a member. Such a record reaches
// the prompt only when the speaker's own message unlocks that member:
// their name, an alias or nickname, a stored relationship phrase ("my
// wife", from the speaker's own relationship edges and the spec's said_as
// phrases), or a household-wide ask ("who is home", "the family"). A
// relationship word with no stored edge unlocks nobody (left out, not
// guessed). Quoted text in the message (a ">" line or a fenced block, the
// shape a pasted web page takes) never unlocks. The speaker's own facts,
// household facts that are about nobody in particular, and every explicit
// tool call are untouched: this only filters recalled context.
import { and, eq, isNull } from "drizzle-orm";
import { db } from "@/db";
import { entities, people } from "@/db/schema";
import { listRelationships } from "@/lib/relationships";
import { speakerNamedAny, speakerStated } from "@/lib/subjects";

/** Asks that directly need the whole household. */
const HOUSEHOLD_ASK_RE = /\b(who(?:'s|\s+is|\s+are)?\s+(?:home|here|in the house|around|at home)|everyone|everybody|the (?:whole )?family|my family|household members|the household)\b/i;

/** The message with quoted text removed: fenced blocks and ">" lines. */
export function withoutQuoted(text: string): string {
  return text.replace(/```[\s\S]*?(```|$)/g, " ").split("\n").filter((line) => !/^\s*>/.test(line)).join("\n");
}

interface Member { personId: string | null; entityIds: Set<string>; names: string[] }

export interface VolunteerGate {
  /** Members the message did not bring up. */
  locked: readonly Member[];
  /** True when a recalled record is about a locked member. */
  blocksRecord(record: { subject_id?: string | null; text: string }): boolean;
  /** True when free text (an earlier chat snippet) names a locked member. */
  blocksText(text: string): boolean;
}

export function volunteerGate(actor: { id: string }, utterance: string): VolunteerGate {
  const said = withoutQuoted(utterance);
  const members = new Map<string, Member>();
  const slot = (key: string, personId: string | null): Member => {
    let m = members.get(key);
    if (!m) { m = { personId, entityIds: new Set(), names: [] }; members.set(key, m); }
    return m;
  };
  const others = db.select({ id: people.id, name: people.displayName }).from(people).where(isNull(people.deletedAt)).all().filter((p) => p.id !== actor.id);
  for (const p of others) {
    const m = slot(p.id, p.id);
    m.names.push(p.name, p.name.split(/\s+/)[0]!);
  }
  const rows = db.select().from(entities).where(and(isNull(entities.deletedAt))).all()
    .filter((e) => e.scope === "household" || e.person === actor.id);
  let selfEntityId: string | null = null;
  for (const e of rows) {
    if (e.accountPersonId === actor.id) { selfEntityId = e.id; continue; }
    if (e.kind !== "person") continue;
    const aliases = JSON.parse(e.aliases) as string[];
    const byName = others.find((p) => p.name.toLowerCase() === e.name.toLowerCase() || p.name.split(/\s+/)[0]!.toLowerCase() === e.name.toLowerCase());
    const personId = e.accountPersonId ?? byName?.id ?? null;
    if (!personId) continue; // a coworker, friend or pet is not a household member
    const m = slot(personId, personId);
    m.entityIds.add(e.id);
    m.names.push(e.name, ...aliases);
  }
  // Relationship phrases the speaker used ("my wife"), resolved through their own stored edges.
  const phraseUnlocked = new Set<string>();
  if (selfEntityId) {
    for (const edge of listRelationships({ id: actor.id, role: "adult" }, selfEntityId)) {
      if (edge.valid_to !== null) continue;
      if (edge.scope !== "household" && edge.person !== actor.id) continue;
      const otherId = edge.from_id === selfEntityId ? edge.to_id : edge.to_id === selfEntityId ? edge.from_id : null;
      if (!otherId || !speakerStated(said, edge.type, [])) continue;
      for (const m of members.values()) if (m.entityIds.has(otherId)) phraseUnlocked.add(m.personId ?? otherId);
    }
  }
  const all = HOUSEHOLD_ASK_RE.test(said);
  const locked = [...members.values()].filter((m) => {
    const names = [...new Set(m.names.filter((n) => n.trim().length >= 2))];
    m.names = names;
    return !all && !speakerNamedAny(said, names) && !(m.personId && phraseUnlocked.has(m.personId));
  });
  const lockedEntityIds = new Set(locked.flatMap((m) => [...m.entityIds]));
  const nameRes = locked.flatMap((m) => m.names).map((n) => new RegExp(`(?<![\\p{L}\\p{N}])${n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\p{L}\\p{N}])`, "iu"));
  const blocksText = (text: string) => nameRes.some((re) => re.test(text));
  return {
    locked,
    blocksText,
    blocksRecord: (record) => (record.subject_id ? lockedEntityIds.has(record.subject_id) : false) || blocksText(record.text),
  };
}
