// REMIND-OTHER: an adult reminds another household member. The name is the model's structured `for` argument, matched
// whole against the household (never read out of a sentence). The job belongs to the recipient; `inputs.from` is the sender.
import { isGuestRole } from "@/lib/audience";
import { isNull } from "drizzle-orm";
import { db } from "@/db";
import { people } from "@/db/schema";
import type { PersonRow } from "@/types";

export type RemindTarget = { kind: "self" } | { kind: "other"; person: PersonRow } | { kind: "unknown"; name: string } | { kind: "ambiguous"; name: string };

const SELF = new Set(["", "me", "myself", "i"]);

export function remindTarget(actor: Pick<PersonRow, "id">, raw: unknown): RemindTarget {
  const name = typeof raw === "string" ? raw.trim() : "";
  const wanted = name.toLowerCase();
  if (SELF.has(wanted)) return { kind: "self" };
  const hits = db.select().from(people).where(isNull(people.deletedAt)).all()
    .filter((p) => !isGuestRole(p.role) && [p.displayName, p.nickname ?? ""].some((n) => n.trim().toLowerCase() === wanted));
  if (hits.length > 1) return { kind: "ambiguous", name };
  const person = hits[0];
  if (!person) return { kind: "unknown", name };
  return person.id === actor.id ? { kind: "self" } : { kind: "other", person };
}
