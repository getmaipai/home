// P2-G11: what the person attached to a waiting message (and to the last sent one, for Retry) is kept in files under the data folder, mode 600, never in
// the database and never in the session's work folder. A restart therefore keeps them, and deleting a session or taking a message back removes them.
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { dataDir } from "@/lib/paths";
import type { PreparedAttachment } from "@/lib/codingAttachments";

const dir = (): string => join(dataDir, "coding-attachments");
const fileOf = (key: string): string => join(dir(), `${key.replace(/[^A-Za-z0-9_-]/g, "_")}.json`);
/** Keys: `q-<queued message id>` for a waiting message, `last-<session id>` for the message Retry would run again. */
export function saveAttachments(key: string, attachments: PreparedAttachment[]): void {
  if (!attachments.length) { forgetAttachments(key); return; }
  mkdirSync(dir(), { recursive: true, mode: 0o700 });
  const file = fileOf(key); writeFileSync(file, JSON.stringify(attachments), { mode: 0o600 }); chmodSync(file, 0o600);
}
export function loadAttachments(key: string): PreparedAttachment[] | undefined {
  try { const file = fileOf(key); return existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as PreparedAttachment[]) : undefined; } catch { return undefined; }
}
export function forgetAttachments(key: string): void { try { rmSync(fileOf(key), { force: true }); } catch { /* already gone */ } }
/** Removes every saved attachment that belongs to one session's waiting messages and its Retry copy. */
export function forgetSessionAttachments(sessionId: string, queuedIds: string[]): void {
  for (const id of queuedIds) forgetAttachments(`q-${id}`);
  forgetAttachments(`last-${sessionId}`);
}
export const hasSavedAttachments = (): boolean => { try { return readdirSync(dir()).length > 0; } catch { return false; } };
