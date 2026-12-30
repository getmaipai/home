// PREP-24: the language one companion replies and speaks in for one person ("Language" on the companion's page).
// "auto" is stored as nothing to do: the reply follows the language the person writes or says, and on a robot the voice follows the
// language read from their words (lib/languageFloor.ts). Adults only, from the same closed list as the turn's `reply_language`.
import { speakerAgeBand, type AgeBand } from "@/lib/ageBand";
import { isAdultBand } from "@/lib/audience";
import { isReplyLanguage, type ReplyLanguage } from "@/lib/replyLanguages";
import { replyLanguageLineFor } from "@/lib/turnMachine/languageLine";
import { getPersonSettingValue } from "@/lib/settings";
import { companionLanguageKey } from "@/settings/companionVoiceKeys";
import type { PersonRow } from "@/types";

/** The chosen tag, or undefined for Auto, no companion, a child or teen, or a value outside the list. `band` is the turn's band when it has one. */
export function companionLanguage(person: PersonRow, companionId: string | null | undefined, band?: AgeBand): ReplyLanguage | undefined {
  if (!companionId || !isAdultBand(band ?? speakerAgeBand(person, new Date()))) return undefined;
  const chosen = getPersonSettingValue(person, companionLanguageKey(companionId));
  return isReplyLanguage(chosen) ? chosen : undefined;
}

/** The reply-language line for this companion's own choice, or "" when it has none (turnNext puts it after the request's and translation's). */
export function companionLanguageLine(person: PersonRow, companionId: string | null | undefined, surfaceClass: Parameters<typeof replyLanguageLineFor>[1], band: AgeBand, kind: Parameters<typeof replyLanguageLineFor>[3]): string {
  return replyLanguageLineFor(companionLanguage(person, companionId, band), surfaceClass, band, kind);
}
