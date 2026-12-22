import { eq } from "drizzle-orm";
import { people } from "@/db/schema";
import { db } from "@/db";
import { getPersonSettingValue, getPersonSettingSource, getSettingValueForPerson } from "@/lib/settings";
import type { VaultRef } from "./vault";

export interface NotesActor { id: string; role: string; notesEnabled?: boolean; companionOf?: string | null }
function actingPerson(actor: NotesActor) { return db.select().from(people).where(eq(people.id, actor.companionOf || actor.id)).get(); }
export function canReadNotes(actor: NotesActor): boolean {
  const person = actingPerson(actor);
  if (actor.companionOf && !person) return false;
  if (actor.notesEnabled !== undefined && !actor.companionOf) return actor.notesEnabled;
  if (person) {
    const setting = actor.companionOf ? getSettingValueForPerson(person.id, "access.notes") : getPersonSettingValue(person, "access.notes");
    if (getPersonSettingSource(person.id, "access.notes") !== undefined) return setting === true;
    return person.role === "adult" || person.role === "admin" || person.role === "owner";
  }
  return actor.role === "adult" || actor.role === "admin" || actor.role === "owner";
}
export function visibleVaults(actor: NotesActor): VaultRef[] {
  if (!canReadNotes(actor)) return [];
  const ownId = actor.companionOf || actor.id;
  return [{ scope: "person", ownerPersonId: ownId }, { scope: "household" }];
}
export function actingRole(actor: NotesActor): string { return actingPerson(actor)?.role ?? actor.role; }
