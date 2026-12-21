// Composer drafts per person and per chat, kept in localStorage under "maipai.draft.<personId>.<chatKey>".
// The hook restores a draft when the composer opens a chat and saves it while the person types, so a
// half-written message survives a reload. Storage is optional: blocked storage never interrupts typing.
import { useEffect, useRef } from "react";

const DRAFT_PREFIX = "maipai.draft.";

/** Removes every stored composer draft and leaves other entries alone. */
export function clearChatDrafts(): void {
  try {
    const keys: string[] = [];
    for (let index = 0; index < window.localStorage.length; index++) {
      const item = window.localStorage.key(index);
      if (item?.startsWith(DRAFT_PREFIX)) keys.push(item);
    }
    keys.forEach((item) => window.localStorage.removeItem(item));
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
  const storageKey = personId && chatKey ? `${DRAFT_PREFIX}${personId}.${chatKey}` : undefined;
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