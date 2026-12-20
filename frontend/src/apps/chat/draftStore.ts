export type ChatDraft = { text: string; savedAt: string };
export const DRAFT_DELAY_MS = 400;
const key = (personId: string, id: string) => `maipai:chat-draft:${personId}:${id}`;

export function readDraft(personId: string | undefined, id: string | undefined): ChatDraft | null {
  if (!personId || !id) return null;
  try {
    const raw = window.localStorage.getItem(key(personId, id));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<ChatDraft>;
    return typeof parsed.text === "string" && parsed.text.length > 0
      ? { text: parsed.text, savedAt: typeof parsed.savedAt === "string" ? parsed.savedAt : new Date().toISOString() }
      : null;
  } catch { return null; }
}

export function saveDraft(personId: string | undefined, id: string | undefined, text: string): void {
  if (!personId || !id) return;
  try {
    if (text.trim()) window.localStorage.setItem(key(personId, id), JSON.stringify({ text, savedAt: new Date().toISOString() }));
    else window.localStorage.removeItem(key(personId, id));
  } catch { /* Blocked storage must not interrupt typing. */ }
}

export function discardDraft(personId: string | undefined, id: string | undefined): void {
  if (!personId || !id) return;
  try { window.localStorage.removeItem(key(personId, id)); } catch { /* Storage is optional. */ }
}

export function clearPersonDrafts(personId: string | undefined): void {
  if (!personId) return;
  try {
    const prefix = `maipai:chat-draft:${personId}:`;
    const keys: string[] = [];
    for (let i = 0; i < window.localStorage.length; i++) {
      const item = window.localStorage.key(i);
      if (item?.startsWith(prefix)) keys.push(item);
    }
    keys.forEach((item) => window.localStorage.removeItem(item));
  } catch { /* Storage is optional. */ }
}
