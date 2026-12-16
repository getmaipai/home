// AV4: which voice block, if any, goes into this person's coding instructions. Null unless the household turned it on, companions are
// on for the person and their own pick (within their age band) is a companion other than the plain default.
import { voiceBlock } from "@/lib/codingInstructions";
import { getHouseholdCompanion, householdCompanionAuthorId } from "@/lib/householdCompanions";
import { DEFAULT_PERSONA } from "@/lib/persona";
import { getHouseholdSettingValue } from "@/lib/settings";
import { conversationPersona } from "@/lib/turnMachine/turnNext";
import type { PersonRow } from "@/types";

export function codingVoiceFor(person: PersonRow): string | null {
  if (getHouseholdSettingValue("coding.companion_tone") !== true) return null;
  const persona = conversationPersona(person, null);
  if (persona.id === DEFAULT_PERSONA.id) return null;
  // A household companion's name is its author's words: it reaches only that author's agent.
  const foreign = getHouseholdCompanion(persona.id) !== null && householdCompanionAuthorId(persona.id) !== person.id;
  return voiceBlock(foreign ? { ...persona, display_name: DEFAULT_PERSONA.display_name } : persona);
}
