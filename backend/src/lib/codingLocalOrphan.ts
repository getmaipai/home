// R4, leftover runs after a Home crash. Pi ends only when the sandbox exec request closes (lib/codingSandbox.ts), so a run that was in flight when Home was killed can
// outlive it inside the machine. At startup, BEFORE the busy sessions are settled, Home writes down that it owes the Stack a stop for each busy hub session; then it
// asks the Stack (stop keeps the workspace; the next start makes a fresh machine on the same folder, as codingSandbox.start does for a stopped one) and marks the debt
// settled or failed. A crash between leaves the row, so the next start tries again, and a session with an owed end does not start its next turn until it is confirmed.
// A delete whose destroy fails stays owed too. Rule 6a: ids and reason codes only.
//
// The debts live in the coding_sandbox_ends table through lib/codingSandboxEnds (five functions); tests pass their own store.
import { and, inArray, ne } from "drizzle-orm";
import { db } from "@/db";
import { codingSessions } from "@/db/schema";
import { appendLogLine } from "@/lib/log";
import { computerOfEnvironment } from "@/lib/codingComputers";
import * as sandboxEnds from "@/lib/codingSandboxEnds";
import { forgetLocalContext } from "@/lib/codingLocalContext";

export type SandboxAction = "stop" | "destroy";
export interface OwedEnd { sessionId: string; action: SandboxAction; since: string; attempts: number }
/** owe is an upsert (destroy wins, stop never replaces destroy); settled deletes only on an action match; failed counts one more attempt with a short code. */
export interface OwedStore {
  owe(sessionId: string, action: SandboxAction): void;
  owed(): OwedEnd[];
  owedFor(sessionId: string): OwedEnd | null;
  settled(sessionId: string, action: SandboxAction): void;
  failed(sessionId: string, action: SandboxAction, code: string): void;
}
let store: OwedStore = sandboxEnds;
export function setOwedStore(next: OwedStore | null): void { store = next ?? sandboxEnds; }

/** The seam of a sandbox this module needs: the same stop and destroy the turn worker uses on Stop, the kill switch and delete. */
export interface EndableSandbox { stop(sessionId: string): Promise<void>; destroy(sessionId: string): Promise<void> }

/** Startup, FIRST: every hub session that was queued, starting, working or waiting on the person is owed a stop, before anything is settled or called. Sessions on a paired computer have no hub machine. */
export function oweLeftoverStops(): string[] {
  const rows = db.select().from(codingSessions).where(and(inArray(codingSessions.state, ["queued", "starting", "working", "needs_you"]), ne(codingSessions.provenance, "dev-seed"))).all();
  const ids = rows.filter((row) => !computerOfEnvironment(row.environmentId)).map((row) => row.id);
  for (const id of ids) store.owe(id, "stop");
  return ids;
}

const reasonOf = (e: unknown): string => String((e as { reason?: unknown })?.reason ?? (e as { name?: unknown })?.name ?? "error").replace(/[^A-Za-z0-9_]/g, "").slice(0, 40) || "error";

/** One end at a time per session: the startup sweep and a turn's own check never both call the Stack for the same session. */
const ending = new Map<string, Promise<boolean>>();
function tryEnd(sandbox: EndableSandbox, sessionId: string, action: SandboxAction): Promise<boolean> {
  const running = ending.get(sessionId);
  if (running) return running.then((ok) => (ok && !store.owedFor(sessionId) ? true : tryEnd(sandbox, sessionId, store.owedFor(sessionId)?.action ?? action)));
  const attempt = endOnce(sandbox, sessionId, action).finally(() => { if (ending.get(sessionId) === attempt) ending.delete(sessionId); });
  ending.set(sessionId, attempt); return attempt;
}
async function endOnce(sandbox: EndableSandbox, sessionId: string, action: SandboxAction): Promise<boolean> {
  try { await (action === "stop" ? sandbox.stop(sessionId) : sandbox.destroy(sessionId)); store.settled(sessionId, action); return true; }
  catch (e) { store.failed(sessionId, action, reasonOf(e)); appendLogLine(`coding leftover_end_failed session=${sessionId} action=${action} reason=${reasonOf(e)}`); return false; }
}

/** Startup, after the runtime exists: try every owed end (the ones written just now and any an earlier start could not finish). */
export async function endLeftoverRuns(sandbox: EndableSandbox): Promise<void> {
  try {
    for (const listed of store.owed()) {
      const debt = store.owedFor(listed.sessionId); // read again: a turn that started meanwhile already ended this run, and its new run must not be stopped
      if (debt) await tryEnd(sandbox, debt.sessionId, debt.action);
    }
  } catch (e) { appendLogLine(`coding leftover_sweep_failed reason=${reasonOf(e)}`); } // called without await at startup: never an unhandled rejection; what is owed stays owed
}

/** Whether an end is still owed for this session. Synchronous, so a turn with nothing owed starts in the same step as before (it still shares a warm-up's sandbox start). */
export const owesEnd = (sessionId: string): boolean => store.owedFor(sessionId) !== null;

/** Before a session's turn starts: an owed end is tried now, or the turn does not start. Throws an error whose `reason` is `leftover_run`. */
export async function assertLeftoverEnded(sandbox: EndableSandbox, sessionId: string): Promise<void> {
  const debt = store.owedFor(sessionId);
  if (debt && !(await tryEnd(sandbox, sessionId, debt.action))) throw Object.assign(new Error("leftover_run"), { reason: "leftover_run" });
}

/** Delete and purge: the destroy is written down, tried, and written off on success. A failure stays owed (retried at the next start) and is thrown to the caller as before. */
export async function destroyOrOwe(sandbox: EndableSandbox | undefined, sessionId: string): Promise<void> {
  forgetLocalContext(sessionId); // the context meter's memory goes with the session
  if (!sandbox) return;
  store.owe(sessionId, "destroy");
  if (!(await tryEnd(sandbox, sessionId, "destroy"))) throw Object.assign(new Error("destroy_failed"), { reason: "destroy_failed" });
}
