// PM-R2: an introduction heard out loud, like "this is my sister Sam", with exactly one face on screen. The face in view becomes a guest under
// the said name, and when a relation word rode along it is stored as a stated relationship from the speaker to that person. One household switch
// decides whether anything is kept; nothing here throws to the caller, since a missed name costs little and a broken turn costs more.
import { and, eq, isNull } from "drizzle-orm";
import { db } from "@/db";
import { people } from "@/db/schema";
import { audienceBand, isGuestRole } from "@/lib/audience";
import { getHouseholdSettingValue } from "@/lib/settings";
import { createGuest, householdNames, LEARN_AT_HOME_KEY } from "@/lib/perception/meetVoice";
import { parseNaming } from "@/lib/perception/naming";
import { recordSpokenRelation } from "@/lib/perception/relations";
import { unnamedInView } from "@/lib/perception/faceInView";
import { nameUnnamedFace } from "@/lib/perception/seenBefore";
import { remembersUnnamed } from "@/lib/robotFaces";
import type { PersonRow } from "@/types";

/** What one heard introduction did: a name was learned for the face in front of the robot. */
export interface IntroductionHeard {
  kind: "named";
  name: string;
  personId: string;
  relation?: string;
}

/** The live person already carrying exactly this display name, so a second introduction does not make a second Sam. */
function personNamed(name: string): string | null {
  return db.select({ id: people.id }).from(people).where(and(eq(people.displayName, name), isNull(people.deletedAt))).get()?.id ?? null;
}

/** Hear one introduction line spoken by `actor` in front of this robot. Null when the line reads as nothing but a name, when the household
 * switch is off, when remembering is off for this robot, when the speaker is a child or a guest, when zero or two or more faces are in view, or
 * when the name belongs to somebody already in the household. */
export function hearIntroduction(input: { deviceId: string; text: string; actor: PersonRow; companion: string | null; now: number }): IntroductionHeard | null {
  try {
    const parsed = parseNaming(input.text);
    if (!parsed || parsed.kind !== "name") return null;
    if (getHouseholdSettingValue(LEARN_AT_HOME_KEY) !== true) return null;
    if (!remembersUnnamed(input.deviceId)) return null;
    // Rules I9 to I13: a child's or a guest's turn never names anybody, the same guard the speaking frame uses.
    if (isGuestRole(input.actor.role) || audienceBand(input.actor) !== "adult") return null;
    const faceId = unnamedInView(input.deviceId, input.now);
    if (!faceId) return null;
    // A household member who never turned voice matching on would otherwise be doubled as a guest under their own name.
    if (householdNames().has(parsed.name.toLowerCase())) return null;

    const personId = personNamed(parsed.name) ?? createGuest(parsed.name);
    nameUnnamedFace(faceId, personId);
    if (parsed.relation) recordSpokenRelation({ speaker: input.actor, named: { id: personId }, relation: parsed.relation });
    return parsed.relation ? { kind: "named", name: parsed.name, personId, relation: parsed.relation } : { kind: "named", name: parsed.name, personId };
  } catch {
    return null;
  }
}