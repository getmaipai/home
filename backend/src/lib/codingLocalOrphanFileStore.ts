// TEMPORARY store for the sandbox ends Home still owes the Stack (see codingLocalOrphan.ts): one small JSON file beside Home's data. It is removed when lib/codingSandboxEnds
// (the same five functions, kept in a table) lands: delete this file and its test, and change the one import in codingLocalOrphan.ts.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { dataDir } from "@/lib/paths";
import { appendLogLine } from "@/lib/log";
import type { OwedEnd, SandboxAction } from "@/lib/codingLocalOrphan";

type Row = OwedEnd & { code?: string };
let fileOverride: string | null = null;
export function __setOwedFileForTests(path: string | null): void { fileOverride = path; }
const file = (): string => fileOverride ?? join(dataDir, "coding-sandbox-ends.json");

function read(): Row[] {
  if (!existsSync(file())) return [];
  try {
    const parsed = JSON.parse(readFileSync(file(), "utf8")) as unknown;
    return Array.isArray(parsed) ? parsed.filter((r): r is Row => !!r && typeof r === "object" && typeof (r as Row).sessionId === "string" && ((r as Row).action === "stop" || (r as Row).action === "destroy") && typeof (r as Row).attempts === "number") : [];
  } catch { return []; }
}
function write(rows: Row[]): void {
  try { mkdirSync(dirname(file()), { recursive: true }); writeFileSync(`${file()}.tmp`, JSON.stringify(rows), { mode: 0o600 }); renameSync(`${file()}.tmp`, file()); }
  catch { appendLogLine("coding sandbox_end_not_saved"); }
}

/** Upsert: a destroy replaces a stop, a stop never replaces a destroy, and the same action keeps its first `since` and its attempts. */
export function owe(sessionId: string, action: SandboxAction): void {
  const rows = read(); const mine = rows.find((r) => r.sessionId === sessionId);
  if (mine && (mine.action === action || mine.action === "destroy")) return;
  write([...rows.filter((r) => r.sessionId !== sessionId), { sessionId, action, since: new Date().toISOString(), attempts: 0 }]);
}
export const owed = (): OwedEnd[] => read().map(({ sessionId, action, since, attempts }) => ({ sessionId, action, since, attempts }));
export const owedFor = (sessionId: string): OwedEnd | null => owed().find((r) => r.sessionId === sessionId) ?? null;
/** Done: removes the row only when the action matches (a finished stop does not clear an owed destroy). */
export function settled(sessionId: string, action: SandboxAction): void { write(read().filter((r) => !(r.sessionId === sessionId && r.action === action))); }
/** An attempt failed: one more attempt counted and the short reason code kept. */
export function failed(sessionId: string, action: SandboxAction, code: string): void {
  write(read().map((r) => (r.sessionId === sessionId && r.action === action ? { ...r, attempts: r.attempts + 1, code: code.replace(/[^A-Za-z0-9_]/g, "").slice(0, 40) } : r)));
}
