// A file named in the thread (a reply or a changed-files card) asks the file panel to open it, at a line when one was named.
// The panel may not be mounted yet, so the ask is kept until the Files tab takes it.
import { useSyncExternalStore } from "react";

export const OPEN_FILE_EVENT = "maipai:open-session-file";
export interface FileRequest { sessionId: string; path: string; line?: number }

let pending: FileRequest | null = null;
const listeners = new Set<() => void>();
const publish = (next: FileRequest | null) => { pending = next; listeners.forEach((listener) => listener()); };

export function requestOpenFile(sessionId: string, path: string, line?: number): void {
  publish({ sessionId, path, ...(line ? { line } : {}) });
  window.dispatchEvent(new CustomEvent(OPEN_FILE_EVENT, { detail: { sessionId } }));
}
/** The Files tab took the ask; a later mount must not reopen it. */
export function takeFileRequest(request: FileRequest): void { if (pending === request) publish(null); }
export function useFileRequest(sessionId: string): FileRequest | null {
  const request = useSyncExternalStore((listener) => { listeners.add(listener); return () => { listeners.delete(listener); }; }, () => pending, () => null);
  return request?.sessionId === sessionId ? request : null;
}

/** `path` or `path:12` (a column after that is ignored) naming one file of the folder: the exact path, or the only one ending in it. */
export function fileRefOf(text: string, files: readonly string[]): { path: string; line?: number } | null {
  const match = /^(.+?)(?::(\d+)(?::\d+)?)?$/.exec(text.trim());
  if (!match) return null;
  const named = match[1]!.replace(/^\.\//, "");
  const ends = files.includes(named) ? [named] : files.filter((file) => file.endsWith(`/${named}`));
  if (ends.length !== 1) return null;
  const line = match[2] ? Number(match[2]) : 0;
  return { path: ends[0]!, ...(line > 0 ? { line } : {}) };
}
