// Family birthdays for one turn. Owner's ruling: anyone who asks may be told a household member's birthday, guests included.
// Only the month and day leave this file: never the year or an age. The family links let the model follow "X's brother's birthday";
// only a recognized household member gets them (never a guest or an unrecognized speaker). Nothing is stored.
import { and, eq, isNull } from "drizzle-orm";
import { db } from "@/db";
import { entities, people, relationships } from "@/db/schema";
import { isGuestRole } from "@/lib/audience";

const MAX_LINKS = 40;
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
/** What the far end of an edge is to the near end. A type missing here is not family and is never listed. */
const TYPE_WORDS: Record<string, string> = {
  sibling_of: "sibling",
  child_of: "parent",
  parent_of: "child",
  relative_of: "relative",
  partner_of: "partner",
  spouse_of: "spouse",
};

/** "March 5" from a stored YYYY-MM-DD, or null. */
function monthDay(birthdate: string | null): string | null {
  const match = birthdate?.match(/^\d{4}-(\d{2})-(\d{2})$/);
  const month = match ? MONTHS[Number(match[1]) - 1] : undefined;
  return month ? `${month} ${Number(match![2])}` : null;
}

export function familyBirthdaysLine(reader: { id: string; role: string }, speakerKnown: boolean): string | null {
  const family = db.select().from(people).where(isNull(people.deletedAt)).all().filter((p) => !isGuestRole(p.role));
  const birthdays = family.flatMap((p) => {
    const day = monthDay(p.birthdate);
    return day ? [`${p.displayName}: ${day}`] : [];
  });
  if (birthdays.length === 0) return null;
  const names = new Map(family.map((p) => [p.id, p.displayName]));
  const byEntity = new Map(db.select().from(entities).where(isNull(entities.deletedAt)).all()
    .flatMap((e) => (e.accountPersonId && names.has(e.accountPersonId) ? [[e.id, names.get(e.accountPersonId)!] as const] : [])));
  const own = speakerKnown && !isGuestRole(reader.role);
  const links = !own ? [] : db.select().from(relationships).where(and(isNull(relationships.deletedAt), isNull(relationships.validTo))).all()
    .filter((r) => !r.sensitive && (r.source === "stated" || r.confirmedByPersonId !== null))
    .filter((r) => r.scope === "household" || r.person === reader.id)
    .flatMap((r) => {
      const from = byEntity.get(r.fromId), to = byEntity.get(r.toId), type = TYPE_WORDS[r.type];
      return from && to && type ? [`${to} is ${from}'s ${r.called?.trim() || type}`] : [];
    })
    .slice(0, MAX_LINKS);
  return [
    "Family birthdays. Anyone who asks may be told one, guests too. Give the month and day only, never a birth year or an age.",
    `${birthdays.join("; ")}.`,
    ...(links.length ? [`Family links: ${links.join("; ")}.`] : []),
  ].join("\n");
}
