// HOME-12 translation mode: "translate for me, English to Spanish" is held for the conversation, set by the model through the assistant tool
// (action translate_mode), never by wording rules. Kept in memory and bounded like the whisper mode: a restart only ends the mode.
import { isReplyLanguage, type ReplyLanguage } from "@/lib/replyLanguages";

const MODE_TTL_MS = 2 * 60 * 60_000;
const MAX_MODES = 200;
const modes = new Map<string, { language: ReplyLanguage; at: number }>();
const keyOf = (ownerId: string, conversationId: string) => `${ownerId}:${conversationId}`;

/** Turns translation on for the conversation with a tag from the closed list, or off with null. `at` is only for tests. */
export function setTranslationMode(ownerId: string | undefined, conversationId: string | undefined, language: string | null, at: number = Date.now()): boolean {
  if (!ownerId || !conversationId) return false;
  const key = keyOf(ownerId, conversationId);
  modes.delete(key);
  if (language === null) return true;
  if (!isReplyLanguage(language)) return false;
  modes.set(key, { language, at });
  while (modes.size > MAX_MODES) modes.delete(modes.keys().next().value as string);
  return true;
}

export function getTranslationMode(ownerId: string | undefined, conversationId: string | undefined): ReplyLanguage | undefined {
  if (!ownerId || !conversationId) return undefined;
  const key = keyOf(ownerId, conversationId);
  const row = modes.get(key);
  if (!row) return undefined;
  if (Date.now() - row.at > MODE_TTL_MS) { modes.delete(key); return undefined; }
  return row.language;
}

export function __resetTranslationModeForTests(): void { modes.clear(); }
