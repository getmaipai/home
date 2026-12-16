// ASSIST-NAME-01: the one place that reads the name a person gave their assistant. It is plain data for labels; it is never put into a prompt.
import { and, eq, isNull } from "drizzle-orm";
import { db } from "@/db";
import { people } from "@/db/schema";
import { getPersonSettingValue } from "@/lib/settings";
import type { PersonRow } from "@/types";

export const ASSISTANT_NAME_MAX = 40;

/** Null when the person has not named it. */
export function assistantNameFor(personId: string): string | null {
  const person = db.select().from(people).where(and(eq(people.id, personId), isNull(people.deletedAt))).get() as PersonRow | undefined;
  if (!person) return null;
  const value = getPersonSettingValue(person, "persona.assistant_name");
  if (typeof value !== "string") return null;
  const name = value.replace(/\s+/g, " ").trim().slice(0, ASSISTANT_NAME_MAX);
  return name === "" ? null : name;
}
