// BOT-LINK-01 (docs/design/bundled-synths-and-bots-2026-12-22.md section 3): an admin may set a robot to a person's own companion. The picker names the
// person beside the companion ("Tessa (Jesse's)") and nothing else about them. A child's or teen's companion is offered only to a manager of that minor.
import { and, eq, isNull } from "drizzle-orm";
import { db } from "@/db";
import { people } from "@/db/schema";
import { canManage } from "@/lib/personLifecycle";
import { speakerAgeBand } from "@/lib/ageBand";
import { linkOf, listLinkIds, readLink } from "@/lib/householdCompanions";
import { companionFits, companionInfo, type CompanionInfo } from "@/lib/robotCompanion";
import type { AgeBand } from "@/lib/ageBand";
import type { PersonRow } from "@/types";

function personOf(id: string): PersonRow | null { return (db.select().from(people).where(and(eq(people.id, id), isNull(people.deletedAt))).get() as PersonRow | undefined) ?? null; }
const possessive = (name: string): string => (name.endsWith("s") ? `${name}'` : `${name}'s`);

/** Whether this admin may set a robot to this link: the owner's own act for an adult's companion; a minor's only for a manager of that minor. */
function mayPick(actor: PersonRow, personId: string): boolean {
  const person = personOf(personId);
  if (!person || (actor.role !== "owner" && actor.role !== "admin")) return false;
  return speakerAgeBand(person, new Date()) === "adult" || canManage(actor, person);
}

export function robotLinkChoices(actor: PersonRow, controls: AgeBand): Array<CompanionInfo & { label: string }> {
  return listLinkIds().flatMap((id) => {
    const link = readLink(id), info = link ? companionInfo(id) : null;
    if (!link || !info || !companionFits(controls, info.floor) || !mayPick(actor, link.person_id)) return [];
    const person = personOf(link.person_id);
    return person ? [{ ...info, label: `${info.name} (${possessive(person.displayName)})` }] : [];
  });
}

/** A plain refusal for a write of a link id into a robot's companion setting, or null. */
export function robotLinkProblem(actor: PersonRow, id: string): string | null {
  const link = readLink(id);
  if (!link) return null;
  if (!mayPick(actor, link.person_id)) return "That companion belongs to someone you do not manage. Pick a synth or one of the companions in the list.";
  return null;
}

export { linkOf };
