// P2-G11: what the person attached to a waiting message, to the last sent message (for Retry) and to messages held by Pause is kept in files under the
// data folder (`coding-attachments/<session id>/<name>.json`, mode 600), never in the database and never in the session's work folder. A restart keeps
// them; taking a message back, deleting the session for good (trash purge) and removing the person delete them. They hold the person's own content, so
// saving goes through mayRetain("attachment") like every other persistence point (Code sessions are adults' and never temporary).
import { chmodSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { mayRetain } from "@/lib/gate/retention";
import { dataDir } from "@/lib/paths";
import type { PreparedAttachment } from "@/lib/codingAttachments";
import { makeDir } from "@/lib/classFolders";

const safe = (part: string): string => part.replace(/[^A-Za-z0-9_-]/g, "_");
const root = (): string => join(dataDir, "coding-attachments");
const sessionDir = (sessionId: string): string => join(root(), safe(sessionId));
const fileOf = (sessionId: string, name: string): string => join(sessionDir(sessionId), `${safe(name)}.json`);
/** Names: `q-<queued message id>` for a waiting message, `last` for the message Retry would run again, `held` for what Pause held for Resume. */
export function saveAttachments(sessionId: string, name: string, attachments: PreparedAttachment[]): void {
  if (!attachments.length || !mayRetain("attachment", { temporary: false, band: "adult" })) { forgetAttachments(sessionId, name); return; }
  makeDir(sessionDir(sessionId), { recursive: true, mode: 0o700 });
  const file = fileOf(sessionId, name); writeFileSync(file, JSON.stringify(attachments), { mode: 0o600 }); chmodSync(file, 0o600);
}
export function loadAttachments(sessionId: string, name: string): PreparedAttachment[] | undefined {
  try { const file = fileOf(sessionId, name); return existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as PreparedAttachment[]) : undefined; } catch { return undefined; }
}
export function forgetAttachments(sessionId: string, name: string): void { try { rmSync(fileOf(sessionId, name), { force: true }); } catch { /* already gone */ } }
/** Everything saved for one session: the final purge and a person's removal call this. */
export function forgetSessionAttachments(sessionId: string): void { try { rmSync(sessionDir(sessionId), { recursive: true, force: true }); } catch { /* already gone */ } }
export const savedAttachmentSessions = (): string[] => { try { return existsSync(root()) ? require("node:fs").readdirSync(root()) as string[] : []; } catch { return []; } };
