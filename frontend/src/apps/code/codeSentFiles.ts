// S12: what was sent with a message shows on it. The transcript keeps each attachment's name (never picture bytes), so a reload shows tiles;
// for as long as the page lives the browser also remembers the pictures it sent (by session and text) and puts the thumbnail back.
import type { CompleteAttachment, ThreadMessageLike } from "@assistant-ui/react";
import type { CodePart } from "./codeApi";

export function storedAttachments(messageId: string, parts: readonly CodePart[]): CompleteAttachment[] {
  return parts.flatMap((p, n): CompleteAttachment[] => p.type === "attachment"
    ? [{ id: `${messageId}:kept:${n}`, type: p.kind === "image" ? "image" : "document", name: p.name, ...(p.mime ? { contentType: p.mime } : {}), status: { type: "complete" }, content: [] }]
    : []);
}

export interface SentFile { name: string; contentType: string; src: string }
export interface Sent { text: string; files: readonly SentFile[] }
const NONE: readonly Sent[] = [];

const bySession = new Map<string, Sent[]>();
const listeners = new Set<() => void>();
const bump = () => { for (const l of listeners) l(); };

export const subscribeSentFiles = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };
/** The pictures this session has sent; a new array each time one is added, so it works as a store snapshot. */
export const sentFor = (sessionId: string): readonly Sent[] => bySession.get(sessionId) ?? NONE;

/** Only pictures are remembered: other files have no preview to show. */
export function rememberSentFiles(sessionId: string, text: string, files: readonly SentFile[]): void {
  const pictures = files.filter((f) => f.contentType.startsWith("image/"));
  if (pictures.length === 0) return;
  bySession.set(sessionId, [...sentFor(sessionId), { text, files: pictures }]);
  bump();
}

export function resetSentFiles(): void { bySession.clear(); bump(); }

const textOf = (row: ThreadMessageLike): string => (typeof row.content === "string" ? row.content : row.content.map((p) => (p.type === "text" ? p.text : "")).join("")).trim();

/** Puts each remembered picture on the newest user row with the same text that has none yet. */
export function withSentFiles(sent: readonly Sent[], rows: ThreadMessageLike[]): ThreadMessageLike[] {
  if (sent.length === 0) return rows;
  const out = [...rows];
  const taken = new Set<number>();
  for (let s = sent.length - 1; s >= 0; s--) {
    const entry = sent[s]!;
    for (let i = out.length - 1; i >= 0; i--) {
      const row = out[i]!;
      if (taken.has(i) || row.role !== "user" || textOf(row) !== entry.text) continue;
      taken.add(i);
      out[i] = { ...row, attachments: [...(row.attachments ?? []).filter((a) => !entry.files.some((f) => f.name === a.name)), ...entry.files.map((f, n): CompleteAttachment => ({ id: `${row.id ?? i}:sent:${n}`, type: "image", name: f.name, contentType: f.contentType, status: { type: "complete" }, content: [{ type: "image", image: f.src }] }))] };
      break;
    }
  }
  return out;
}
