"use client";

// HOME-12 translation mode: a per-conversation "Translate to <language>" choice. While it is on, every turn of that conversation carries
// `reply_language` (a BCP-47 tag from the hub's closed list, backend/src/lib/replyLanguages.ts) and the chip says "Translating to X".
// Adults only (the hub ignores it for a child or teen, so the control is not offered to them). The choice lives with the open page, per
// conversation, and a new chat's choice moves to the conversation once the first send gives it an id.
import { createContext, useCallback, type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { i18n } from "@lingui/core";
import { Badge } from "@maipai/ui/src/dashboard/components/ui/badge";
import { Button } from "@maipai/ui/src/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuLabel, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger } from "@maipai/ui/src/ui/dropdown-menu";
import { getIcon } from "@maipai/ui/src/icons";

const NAMES = {
  "en-US": "American English", "en-GB": "British English", es: "Spanish", "pt-BR": "Brazilian Portuguese",
  fr: "French", de: "German", it: "Italian", nl: "Dutch", ja: "Japanese", ko: "Korean", "zh-CN": "Simplified Chinese",
  ar: "Arabic", hi: "Hindi", ru: "Russian", pl: "Polish", tr: "Turkish", vi: "Vietnamese", sv: "Swedish",
} as const;
export type ReplyLanguageTag = keyof typeof NAMES;
export const REPLY_LANGUAGE_CHOICES = Object.keys(NAMES) as ReplyLanguageTag[];

export function replyLanguageLabel(tag: string): string {
  return (NAMES as Record<string, string>)[tag] ?? tag;
}

const NEW_CHAT = "\u0000new";
const remembered = new Map<string, ReplyLanguageTag | null>();
export function rememberReplyLanguage(conversationId: string | undefined, language: ReplyLanguageTag | null): void {
  remembered.set(conversationId ?? NEW_CHAT, language);
}
export function recallReplyLanguage(conversationId: string | undefined): ReplyLanguageTag | null {
  return remembered.get(conversationId ?? NEW_CHAT) ?? null;
}

export interface ReplyLanguageValue {
  language: ReplyLanguageTag | null;
  setLanguage: (language: ReplyLanguageTag | null) => void;
  /** False for a child or teen and outside a chat page: nothing is offered and nothing is sent. */
  available: boolean;
}
export const ReplyLanguageContext = createContext<ReplyLanguageValue | null>(null);

/** The page's one holder of the choice, per conversation. */
export function useReplyLanguageState(conversationId: string | undefined, adult: boolean): ReplyLanguageValue {
  const [language, setLanguageState] = useState<ReplyLanguageTag | null>(() => recallReplyLanguage(conversationId));
  const previousId = useRef(conversationId);
  const ref = useRef<ReplyLanguageTag | null>(language);
  ref.current = language;
  useEffect(() => {
    const before = previousId.current;
    previousId.current = conversationId;
    if (before === conversationId) return;
    // A new chat that just got its id keeps the choice made on it; any other change loads that conversation's own choice.
    if (before === undefined && conversationId !== undefined) { rememberReplyLanguage(conversationId, ref.current); rememberReplyLanguage(undefined, null); return; }
    setLanguageState(recallReplyLanguage(conversationId));
  }, [conversationId]);
  const setLanguage = useCallback((next: ReplyLanguageTag | null) => { rememberReplyLanguage(previousId.current, next); setLanguageState(next); }, []);
  return useMemo<ReplyLanguageValue>(() => ({ language: adult ? language : null, setLanguage, available: adult }), [adult, language, setLanguage]);
}

const LanguagesIcon = getIcon("globe");
const CloseIcon = getIcon("x");

/** The plain chip: "Translating to Spanish", with a small button that turns it off. Nothing while off or unavailable.
 * A plain function, not a component: RULES.md rule 9 keeps Home from wrapping a kit Element, so each use site renders the Element itself. */
export function replyLanguageChip(context: ReplyLanguageValue | null | undefined): ReactNode {
  if (!context?.available || !context.language) return null;
  const name = replyLanguageLabel(context.language);
  // On a phone the composer row has no room for the words: the pressed Translate button already says it is on, and its menu turns it off.
  return (
    <span className="hidden sm:contents" data-slot="reply-language-chip-wrap">
      <Badge variant="outline" data-slot="reply-language-chip">
        {i18n._({ id: "Translating to {language}", message: "Translating to {language}", values: { language: name } })}
        <Button type="button" variant="ghost" size="icon-xs" aria-label={i18n._({ id: "Stop translating", message: "Stop translating" })} onClick={() => context.setLanguage(null)}>
          <CloseIcon aria-hidden="true" />
        </Button>
      </Badge>
    </span>
  );
}

/** "Translate to <language>": one menu with Off and the closed list; picking a language turns translation on for this conversation. */
export function translateMenu(context: ReplyLanguageValue | null | undefined): ReactNode {
  if (!context?.available) return null;
  const { language, setLanguage } = context;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button type="button" variant={language ? "default" : "ghost"} size="icon-sm" aria-label={i18n._({ id: "Translate replies", message: "Translate replies" })} aria-pressed={language !== null} title={i18n._({ id: "Translate replies", message: "Translate replies" })}>
          <LanguagesIcon aria-hidden="true" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuLabel>{i18n._({ id: "Translate to", message: "Translate to" })}</DropdownMenuLabel>
        <DropdownMenuRadioGroup value={language ?? "off"} onValueChange={(next) => setLanguage(next === "off" ? null : (next as ReplyLanguageTag))}>
          <DropdownMenuRadioItem value="off">{i18n._({ id: "Off", message: "Off" })}</DropdownMenuRadioItem>
          {REPLY_LANGUAGE_CHOICES.map((tag) => <DropdownMenuRadioItem key={tag} value={tag}>{replyLanguageLabel(tag)}</DropdownMenuRadioItem>)}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
