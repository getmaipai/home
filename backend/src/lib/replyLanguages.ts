// HOME-12 translation mode: the closed list of languages a turn may ask the reply to be in (`reply_language` on the turn request).
// The four UI languages (supportedLocales.ts) plus a short list of common ones. A tag outside this list is a plain 400, never prompt text.
import { SUPPORTED_LOCALES } from "@/lib/supportedLocales";

const COMMON = ["fr", "de", "it", "nl", "ja", "ko", "zh-CN", "ar", "hi", "ru", "pl", "tr", "vi", "sv"] as const;
export const REPLY_LANGUAGES = [...SUPPORTED_LOCALES, ...COMMON] as const;
export type ReplyLanguage = (typeof REPLY_LANGUAGES)[number];

const NAMES: Readonly<Record<ReplyLanguage, string>> = Object.freeze({
  "en-US": "American English", "en-GB": "British English", es: "Spanish", "pt-BR": "Brazilian Portuguese",
  fr: "French", de: "German", it: "Italian", nl: "Dutch", ja: "Japanese", ko: "Korean", "zh-CN": "Simplified Chinese",
  ar: "Arabic", hi: "Hindi", ru: "Russian", pl: "Polish", tr: "Turkish", vi: "Vietnamese", sv: "Swedish",
});

export function isReplyLanguage(value: unknown): value is ReplyLanguage {
  return typeof value === "string" && (REPLY_LANGUAGES as readonly string[]).includes(value);
}

export function replyLanguageName(tag: ReplyLanguage): string {
  return NAMES[tag];
}
