// COMPANION-PROMPT-01: the prefix this hub sent before the generated companion prompt (companionPrompt.ts). It stays as the DEFAULT
// until the household turns on `chat.companion_prompt`, so landing the generator changes no spoken or written reply on its own.
// Remove this file, the setting and the switch in turnShared.ts when the owner retires the old prefix.
import { composePersonaPrompt, INFORMATION_HANDLING_POLICY, NATURALNESS_POLICY, WRITTEN_ANSWER_GUIDANCE, type Persona } from "@/lib/persona";
import type { SurfaceClass } from "@/lib/surfaceClass";

const PRIVACY_SENTENCE = "Nothing you say leaves this house.";
const PHOTO_IDENTITY_SENTENCE = "You cannot tell who a person in a photo is.";

export const MAX_RULES_SECTION_CHARS = 1350;
export const MAX_NATURALNESS_SECTION_CHARS = 500;
// 2000: the largest bundled voice card with its favorites line is 1913 (Tessa), the longest possible favorites line adds 6 more, and a card cut at the old 1900 lost its last sentence on the old prefix.
export const MAX_COMPANION_SECTION_CHARS = 2000;
const MAX_WRITTEN_VOICE_SECTION_CHARS = MAX_COMPANION_SECTION_CHARS + MAX_RULES_SECTION_CHARS + MAX_NATURALNESS_SECTION_CHARS;

export function capSection(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  if (maxChars <= 3) return text.slice(0, maxChars);
  return text.slice(0, maxChars - 3) + "...";
}


/** The old identity line. */
export function legacyIdentityLine(identityName: string): string {
  return `You are ${identityName}, a private, self-hosted AI assistant for this household.`;
}

/** The old stable prefix parts, byte for byte. */
export function legacyStablePrefixParts(persona: Persona, surfaceClass: SurfaceClass, identityName?: string): { id: string; text: string }[] {
  const name = identityName ?? persona.display_name;
  const suffix = `${PRIVACY_SENTENCE} ${PHOTO_IDENTITY_SENTENCE}`;
  if (surfaceClass === "written") {
    const parts = [
      { id: "identity", text: legacyIdentityLine(name) },
      { id: "surface-suffix", text: suffix },
      { id: "written-guidance", text: WRITTEN_ANSWER_GUIDANCE },
    ];
    const voiceSection = capSection(composePersonaPrompt(persona, "written"), MAX_WRITTEN_VOICE_SECTION_CHARS);
    return voiceSection.length > 0 ? [...parts, { id: "persona-voice", text: voiceSection }] : parts;
  }
  return [
    { id: "identity", text: legacyIdentityLine(name) },
    { id: "surface-suffix", text: suffix },
    { id: "persona-voice", text: capSection(composePersonaPrompt(persona, surfaceClass), MAX_COMPANION_SECTION_CHARS) },
    { id: "information-rules", text: capSection(INFORMATION_HANDLING_POLICY, MAX_RULES_SECTION_CHARS) },
    { id: "naturalness", text: capSection(NATURALNESS_POLICY, MAX_NATURALNESS_SECTION_CHARS) },
  ];
}
