// I18N-C1: the one fixed language line of the chat turn's system prompt.
// A closed table keyed by the validated `resolveLocale` value, declared
// here and nowhere else. An adult's written turn in a locale with an entry
// gets that line at the end of the stable prefix; every other locale
// (`en-US`, `en-GB`) has no entry, so its prompt is unchanged byte for
// byte. The line is language only: nothing about length, style, register,
// tools or search, and no setting text is ever pasted into it.
import { isWrittenAdultTurn } from "@/lib/surfaceClass";
import type { SurfaceClass } from "@/lib/surfaceClass";
import { isReplyLanguage, replyLanguageName } from "@/lib/replyLanguages";
import type { TurnSignal } from "@maipai/spec/gen/ts/turn-signal.js";
import { isAdultBand } from "@/lib/audience";

export { REPLY_LANGUAGES, replyLanguageName } from "@/lib/replyLanguages";

export const LANGUAGE_LINES: Readonly<Record<string, string>> = Object.freeze({
  es: "The person's language is Spanish. Answer in Spanish unless they write in another language.",
  "pt-BR": "The person's language is Brazilian Portuguese. Answer in Portuguese unless they write in another language.",
});

/** "" (no line) unless this is a written adult turn (isWrittenAdultTurn) and the locale has a table entry. */
export function languageLineFor(locale: string | undefined, surfaceClass: SurfaceClass | undefined, ageBand: TurnSignal["age_band"]): string {
  if (!locale || !isWrittenAdultTurn(surfaceClass, ageBand)) return "";
  return Object.prototype.hasOwnProperty.call(LANGUAGE_LINES, locale) ? LANGUAGE_LINES[locale]! : "";
}

/**
 * HOME-12 translation mode: the one fixed line for a turn that carries `reply_language`. Same closed-table approach as above:
 * the tag must be on the closed list (the schema already refuses anything else), the line is language only, and it takes the place
 * of the person's own locale line (never both). Adults only, written or spoken; a child's or teen's prompt is unchanged, and a bare,
 * background (system task) or Code turn never gets it. Its wording differs from the locale line on purpose: that one yields to the
 * language the person writes in, while a translation asks for the named language whatever the message is written in.
 */
export function replyLanguageLineFor(tag: string | undefined, surfaceClass: SurfaceClass | undefined, ageBand: TurnSignal["age_band"], kind: { bare?: boolean; background?: boolean; code?: boolean }): string {
  if (!isReplyLanguage(tag) || !isAdultBand(ageBand) || surfaceClass === "glance" || kind.bare || kind.background || kind.code) return "";
  const name = replyLanguageName(tag);
  return `Reply in ${name}. Write the whole reply in ${name}, whatever language the message is in.`;
}

/** HOME-12 translation mode held by the assistant tool: translate what the person says, say only the translation. Adults only; a child's or teen's prompt is unchanged. */
export function translationLineFor(tag: string | undefined, surfaceClass: SurfaceClass | undefined, ageBand: TurnSignal["age_band"]): string {
  if (!isReplyLanguage(tag) || !isAdultBand(ageBand) || surfaceClass === "glance") return "";
  const name = replyLanguageName(tag);
  return `Translation mode is on. Translate what the person says into ${name} and reply with only the translation, in ${name}, until they ask you to stop.`;
}
