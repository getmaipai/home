// SPEECH-STYLE-02: the speech style for the companion a spoken turn belongs to, resolved per request in the same place the voice is
// (rule 14): the companion's own style plus the household's `companion.speech_rate.<id>`. Never prose in the prompt.
import { getHouseholdSettingValue } from "@/lib/settings";
import { getHouseholdCompanion, linkBaseId } from "@/lib/householdCompanions";
import { PERSONAS, personaFromManifest } from "@/lib/persona";
import { resolveSpeechStyle, type ResolvedSpeechStyle } from "@/lib/speechStyle";
import { companionSpeechRateKey } from "@/settings/companionVoiceKeys";

/** FEEL-8: in quiet hours the companion's own rate is capped to sparse, so the voice is softer (fewer sounds, none lively). */
export function speechStyleForCompanion(companionId: string | null | undefined, quiet = false): ResolvedSpeechStyle | null {
  const style = ownSpeechStyle(companionId);
  if (!quiet) return style;
  const base = style ?? resolveSpeechStyle(undefined, "sparse");
  return base && { ...base, rate: base.rate === "none" ? "none" : "sparse" };
}

function ownSpeechStyle(companionId: string | null | undefined): ResolvedSpeechStyle | null {
  if (!companionId) return null;
  const household = getHouseholdCompanion(companionId);
  const persona = PERSONAS.find((p) => p.id === companionId) ?? (household ? personaFromManifest(companionId, household, true) : null);
  const own = getHouseholdSettingValue(companionSpeechRateKey(companionId));
  const baseId = linkBaseId(companionId); // LINK-01: a link with no rate of its own follows the synth's.
  const rate = baseId && (own === undefined || own === null || own === "default") ? getHouseholdSettingValue(companionSpeechRateKey(baseId)) : own;
  return resolveSpeechStyle(persona?.speech_style, rate);
}
