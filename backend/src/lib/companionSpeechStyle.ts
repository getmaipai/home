// SPEECH-STYLE-02: the speech style for the companion a spoken turn belongs to, resolved per request in the same place the voice is
// (rule 14): the companion's own style plus the household's `companion.speech_rate.<id>`. Never prose in the prompt.
import { getHouseholdSettingValue } from "@/lib/settings";
import { getHouseholdCompanion } from "@/lib/householdCompanions";
import { PERSONAS, personaFromManifest } from "@/lib/persona";
import { resolveSpeechStyle, type ResolvedSpeechStyle } from "@/lib/speechStyle";
import { companionSpeechRateKey } from "@/settings/companionVoiceKeys";

export function speechStyleForCompanion(companionId: string | null | undefined): ResolvedSpeechStyle | null {
  if (!companionId) return null;
  const household = getHouseholdCompanion(companionId);
  const persona = PERSONAS.find((p) => p.id === companionId) ?? (household ? personaFromManifest(companionId, household, true) : null);
  return resolveSpeechStyle(persona?.speech_style, getHouseholdSettingValue(companionSpeechRateKey(companionId)));
}
