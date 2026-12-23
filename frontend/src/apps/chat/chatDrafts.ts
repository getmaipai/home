// Composer drafts per person and per chat, kept in localStorage under "maipai.draft.v2:<personId>:<chatKey>".
// The hook restores a draft when the composer opens a chat and saves it while the person types, so a
// half-written message survives a reload. Storage is optional: blocked storage never interrupts typing.
import { useEffect, useRef } from "react";

const LEGACY_PREFIX = "maipai.draft.";
const DRAFT_PREFIX = "maipai.draft.v2:";
const SESSION_KEY = "maipai.draft-session";

/** The storage key for one person's draft in one chat. */
export function chatDraftKey(personId: string, chatKey: string): string {
  return `${DRAFT_PREFIX}${personId}:${chatKey}`;
}

function removeKeys(match: (key: string) => boolean): void {
  try {
    const keys: string[] = [];
    for (let index = 0; index < window.localStorage.length; index++) {
      const item = window.localStorage.key(index);
      if (item && match(item)) keys.push(item);
    }
    keys.forEach((item) => window.localStorage.removeItem(item));
  } catch { /* Storage is optional. */ }
}

/** Removes every stored composer draft (all people, and legacy keys) and leaves other entries alone. */
export function clearChatDrafts(): void {
  removeKeys((item) => item.startsWith(LEGACY_PREFIX));
}

/** Removes one person's drafts, plus any legacy key that has no person in it. */
export function clearPersonChatDrafts(personId: string): void {
  removeKeys((item) => item.startsWith(`${DRAFT_PREFIX}${personId}:`) || (item.startsWith(LEGACY_PREFIX) && !item.startsWith(DRAFT_PREFIX)));
}

/**
 * Called when a person's session is active. Legacy drafts are removed, and when the browser last held a
 * different person's session, that person's drafts go too. The same person after a reload keeps theirs.
 */
export function syncDraftSession(personId: string): void {
  try {
    const previous = window.localStorage.getItem(SESSION_KEY);
    removeKeys((item) => item.startsWith(LEGACY_PREFIX) && !item.startsWith(DRAFT_PREFIX));
    if (previous && previous !== personId) clearPersonChatDrafts(previous);
    window.localStorage.setItem(SESSION_KEY, personId);
  } catch { /* Storage is optional. */ }
}

/**
 * Keeps the composer text for one chat in sync with storage.
 *
 * On first mount and whenever the person or chat changes, a stored draft is handed back through
 * `setText`, but only when the composer is still empty. The text present in the render where the key
 * changes belongs to the previous chat, so it is not written under the new key. After that, every text
 * change for the same key writes the draft, and an empty text removes the entry.
 */
export function useChatDraft(
  personId: string | undefined,
  chatKey: string | undefined,
  text: string,
  setText: (text: string) => void,
): void {
  const storageKey = personId && chatKey ? chatDraftKey(personId, chatKey) : undefined;
  useEffect(() => { if (personId) syncDraftSession(personId); }, [personId]);
  const seen = useRef<{ key: string | undefined; text: string }>({ key: undefined, text });

  useEffect(() => {
    if (!storageKey) return;
    if (seen.current.key !== storageKey) {
      let stored: string | null = null;
      try { stored = window.localStorage.getItem(storageKey); } catch { stored = null; }
      seen.current = { key: storageKey, text };
      if (stored && !text) setText(stored);
      return;
    }
    if (seen.current.text === text) return;
    seen.current = { key: storageKey, text };
    try {
      if (text) window.localStorage.setItem(storageKey, text);
      else window.localStorage.removeItem(storageKey);
    } catch { /* Blocked storage must not interrupt typing. */ }
  });
}