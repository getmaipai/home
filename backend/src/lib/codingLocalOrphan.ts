// R4, leftover runs after a Home crash. Pi ends only when the sandbox exec request closes (lib/codingSandbox.ts), so a run that was in flight when Home was killed can
// outlive it inside the machine. At startup Home asks the Stack to stop the machine of every session that was busy (stop keeps the workspace; the next start makes a
// fresh machine on the same folder, as codingSandbox.start already does for a stopped one). A stop or destroy that fails is written to a small file beside Home's data
// and retried: a session with a recorded stop does not start its next turn until the stop is confirmed. Rule 6a: ids and reason codes only.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { and, inArray, ne } from "drizzle-orm";
import { db } from "@/db";
import { codingSessions } from "@/db/schema";
import { appendLogLine } from "@/lib/log";
import { dataDir } from "@/lib/paths";
import { computerOfEnvironment } from "@/lib/codingComputers";

/** The seam of a sandbox this module needs: the same stop and destroy the turn worker uses on Stop, the kill switch and delete. */
export interface EndableSandbox { stop(sessionId: string): Promise<void>; destroy(sessionId: string): Promise<void> }
export type PendingEnd = { sessionId: string; action: "stop" | "destroy"; since: string };

let fileOverride: string | null = null;
export function __setPendingEndsFileForTests(path: string | null): void { fileOverride = path; }
const file = (): string => fileOverride ?? join(dataDir, "coding-pending-ends.json");

function read(): PendingEnd[] {
  try {
    const parsed = JSON.parse(readFileSync(file(), "utf8")) as unknown;
    return Array.isArray(parsed) ? parsed.filter((p): p is PendingEnd => !!p && typeof p === "object" && typeof (p as PendingEnd).sessionId === "string" && ((p as PendingEnd).action === "stop" || (p as PendingEnd).action === "destroy")) : [];
  } catch { return []; }
}
function write(list: PendingEnd[]): void {
  try { mkdirSync(dirname(file()), { recursive: true }); writeFileSync(`${file()}.tmp`, JSON.stringify(list), { mode: 0o600 }); renameSync(`${file()}.tmp`, file()); }
  catch { appendLogLine("coding pending_end_not_saved"); }
}
export const pendingEnds = (): PendingEnd[] => (existsSync(file()) ? read() : []);
function record(sessionId: string, action: PendingEnd["action"]): void {
  const rest = read().filter((p) => p.sessionId !== sessionId);
  write([...rest, { sessionId, action, since: new Date().toISOString() }]); // destroy wins over stop: the machine must go either way
}
function clear(sessionId: string, action: PendingEnd["action"]): void { write(read().filter((p) => !(p.sessionId === sessionId && p.action === action))); }

/** Sessions that were queued, starting, working or waiting on the person when Home stopped. Read BEFORE settleSessionsAtStartup moves them to idle. Sessions on a paired computer have no hub machine. */
export function busySessionIdsAtStartup(): string[] {
  const rows = db.select().from(codingSessions).where(and(inArray(codingSessions.state, ["queued", "starting", "working", "needs_you"]), ne(codingSessions.provenance, "dev-seed"))).all();
  return rows.filter((row) => !computerOfEnvironment(row.environmentId)).map((row) => row.id);
}

const reasonOf = (e: unknown): string => String((e as { reason?: unknown })?.reason ?? (e as { name?: unknown })?.name ?? "error").replace(/[^A-Za-z0-9_]/g, "").slice(0, 40) || "error";

async function tryEnd(sandbox: EndableSandbox, sessionId: string, action: PendingEnd["action"]): Promise<boolean> {
  try { await (action === "stop" ? sandbox.stop(sessionId) : sandbox.destroy(sessionId)); clear(sessionId, action); return true; }
  catch (e) { record(sessionId, action); appendLogLine(`coding leftover_end_failed session=${sessionId} action=${action} reason=${reasonOf(e)}`); return false; }
}

/** Startup, after the runtime exists: stop exactly the machines of the sessions that were busy, then retry every end an earlier start could not finish. */
export async function endLeftoverRuns(sandbox: EndableSandbox, busyIds: readonly string[]): Promise<void> {
  for (const sessionId of busyIds) await tryEnd(sandbox, sessionId, "stop");
  await retryPendingEnds(sandbox);
}
/** Every recorded stop and destroy once more. Called at startup. */
export async function retryPendingEnds(sandbox: EndableSandbox): Promise<void> {
  for (const pending of read()) await tryEnd(sandbox, pending.sessionId, pending.action);
}

/** Before a session's turn starts: an old run whose end was not confirmed is ended now, or the turn does not start. Throws an error with reason `leftover_run`. */
export async function assertLeftoverEnded(sandbox: EndableSandbox, sessionId: string): Promise<void> {
  const mine = read().filter((p) => p.sessionId === sessionId);
  for (const pending of mine) if (!(await tryEnd(sandbox, sessionId, pending.action))) throw Object.assign(new Error("leftover_run"), { reason: "leftover_run" });
}

/** The delete path: destroy the machine; a failure is recorded and retried at the next startup instead of dropped (a later start or purge removes what is left). */
export async function destroyRecordingFailure(sandbox: EndableSandbox | undefined, sessionId: string): Promise<void> {
  if (!sandbox) return;
  await tryEnd(sandbox, sessionId, "destroy");
}
