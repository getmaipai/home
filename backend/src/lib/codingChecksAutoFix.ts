// CODE-PR-07 (docs/design/code-pr-ci-loop-2026-12-25.md 3.5): "Fix failing checks by itself". OFF by default, per session, set only by the owning adult's own confirmed tap
// (routes/codingSessions.ts, `confirm: true`). The model, a tool call, a turn's output and a setting default cannot set or read it. When on, the checks watcher hands this file a fresh
// failure card; this file decides whether the same fix turn the "Fix it" tap starts may start now, and the watcher's own `fixFailedChecks` starts it (one implementation, passed in as `start`).
// What this file never does: it makes no host call, runs no git command, and changes nothing about the pull request. The fix turn ends in commits the person reviews; the note says "It never
// pushes", and `fixFailedChecks` tells the worker not to push. Limits: 3 attempts per pull request (the stored `fix_attempts`), one turn at a time, only an idle session with nothing else waiting.
// It turns itself off, with one plain `checks` line, after 3 attempts, on a scope stop or any other end of the watch, when the person sends their own message, and when Coding is off or the
// person is no longer admitted. The switch is stored on the pull request row (`coding_pull_requests.auto_fix_on_at`, null is off), so a hub restart keeps it and a different pull request never inherits it; the attempt count is that row's `fix_attempts`. Only the person-spoke baseline is in memory (after a restart it starts at the thread's current count). Log lines: none here (rule 6a).
import { eq, isNotNull } from "drizzle-orm";
import { db } from "@/db";
import { codingPullRequests, codingWorktrees, people } from "@/db/schema";
import { getPullRequest, pullRequestForSession, requirePullRequestAccess, upsertPullRequest, type PullRequestRow } from "@/lib/codingPullRequestStore";
import { CodingSessionError, getSessionRow } from "@/lib/codingSessions";
import { appendCodingMessage, listCodingMessages, liveCodingMessages } from "@/lib/codingTranscript";
import { pendingRequestsFor } from "@/lib/codingBridge";
import { nextHlc } from "@/lib/hlc";
import { newCodingRequestId } from "@/lib/id";
import type { PersonRow } from "@/types";

export const MAX_AUTO_FIX_ATTEMPTS = 3;
const START_STATES = ["idle", "needs_you"]; // never working, queued, starting, paused, blocked, done, failed or archived
const PERSON_SPOKE = "Fix by itself is off because you sent a message. Turn it on again if you want it.";
const NO_ACCESS = "Fix by itself is off because Coding is not available to you right now. Turn it on again once it is.";
const ENDED = "Fix by itself is off because Home stopped watching the checks on this pull request. Turn it on again when you want it.";

type Row = typeof codingPullRequests.$inferSelect;
/** pull request id -> how many messages of the person's the thread held when the switch was set or an automatic fix was sent. A later count means the person spoke. In memory: after a restart it starts again at the current count. */
const baselines = new Map<string, number>();
export function __resetAutoFixForTests(): void { baselines.clear(); }

const userMessages = (personId: string, sessionId: string): number => listCodingMessages(personId, sessionId).filter((m) => m.role === "user").length;
const personOf = (id: string): PersonRow | undefined => db.select().from(people).where(eq(people.id, id)).get() as PersonRow | undefined;
const sessionOf = (row: Row): string | null => row.sessionId ?? (row.worktreeId ? db.select({ s: codingWorktrees.sessionId }).from(codingWorktrees).where(eq(codingWorktrees.id, row.worktreeId)).get()?.s ?? null : null);
const baselineOf = (row: Row, sessionId: string): number => { let n = baselines.get(row.id); if (n === undefined) { n = userMessages(row.personId, sessionId); baselines.set(row.id, n); } return n; };
/** Every pull request with the switch on (a handful at most). */
const onRows = (): Row[] => db.select().from(codingPullRequests).where(isNotNull(codingPullRequests.autoFixOnAt)).all();
const onRowFor = (personId: string, sessionId: string): Row | undefined => onRows().find((r) => r.personId === personId && sessionOf(r) === sessionId);
const setOn = (id: string, at: number | null): void => { db.update(codingPullRequests).set({ autoFixOnAt: at, updatedAt: new Date().toISOString(), hlc: nextHlc() }).where(eq(codingPullRequests.id, id)).run(); };

function ownSession(person: PersonRow, sessionId: string): void {
  requirePullRequestAccess(person);
  if (!getSessionRow(person.id, sessionId)) throw new CodingSessionError("not_found", "That session was not found. It may have been deleted.");
}

function worktreePullRequest(personId: string, sessionId: string): Row | null {
  const wt = db.select().from(codingWorktrees).where(eq(codingWorktrees.sessionId, sessionId)).get();
  return wt && wt.personId === personId ? db.select().from(codingPullRequests).where(eq(codingPullRequests.worktreeId, wt.id)).get() ?? null : null;
}

/** The person's own tap. Owner and adults only; another person's, an admin's and an unknown session all read "not found". Needs the session's open pull request: the switch belongs to it. */
export function enableAutoFix(person: PersonRow, sessionId: string, confirm: true): { enabled: true } {
  if (confirm !== true) throw new CodingSessionError("not_allowed", "Fix by itself needs your own confirmation. Tap it in the session to turn it on.");
  ownSession(person, sessionId);
  const open = pullRequestForSession(person, sessionId) ?? worktreePullRequest(person.id, sessionId);
  if (!open || open.state !== "open") throw new CodingSessionError("not_found", "This session has no open pull request yet. Open one from the session, then turn on Fix by itself.");
  baselines.set(open.id, userMessages(person.id, sessionId));
  setOn(open.id, Date.now());
  return { enabled: true };
}

/** Turning it off needs no confirmation. */
export function disableAutoFix(person: PersonRow, sessionId: string): { enabled: false } {
  ownSession(person, sessionId);
  for (const r of onRows()) if (r.personId === person.id && sessionOf(r) === sessionId) { setOn(r.id, null); baselines.delete(r.id); }
  return { enabled: false };
}

export function autoFixState(person: PersonRow, sessionId: string): { enabled: boolean } {
  ownSession(person, sessionId);
  return { enabled: onRowFor(person.id, sessionId) !== undefined };
}

/** Off for one pull request, with one plain line in the thread (nothing in it but words: no title, link, check or repository). */
function turnOffRow(row: Row, message: string): void {
  setOn(row.id, null); baselines.delete(row.id);
  try {
    const sessionId = sessionOf(row);
    if (!sessionId || !getSessionRow(row.personId, sessionId)) return;
    appendCodingMessage({ sessionId, personId: row.personId, role: "system", parts: [{ type: "checks", request_id: newCodingRequestId(), pull_request: row.number, head: "", state: "unknown", status: "info", kit_status: "degraded", word: "Fix by itself is off", message, items: [] }] });
  } catch { /* a failed line never fails the watcher */ }
}

/** The watch of one pull request ended or was dropped for any reason: its switch goes with it. */
export function autoFixWatchEnded(prId: string): void {
  const row = db.select().from(codingPullRequests).where(eq(codingPullRequests.id, prId)).get();
  if (row && row.autoFixOnAt !== null) turnOffRow(row, ENDED);
}

/** The person sent their own message (the messages route calls this first, so a message that only joins the queue counts too). */
export function autoFixPersonSpoke(person: PersonRow, sessionId: string): void {
  const row = onRowFor(person.id, sessionId); if (row) turnOffRow(row, PERSON_SPOKE);
}

/** Once per tick: Coding off, a person no longer admitted, a pull request that is no longer open, or a message the person sent turns it off. */
export function sweepAutoFix(): void {
  for (const row of onRows()) {
    try {
      const person = personOf(row.personId);
      if (!person) { setOn(row.id, null); continue; }
      try { requirePullRequestAccess(person); } catch { turnOffRow(row, NO_ACCESS); continue; }
      const sessionId = sessionOf(row);
      if (!sessionId || !getSessionRow(person.id, sessionId)) { setOn(row.id, null); continue; }
      if (row.state !== "open") { turnOffRow(row, ENDED); continue; }
      if (userMessages(person.id, sessionId) > baselineOf(row, sessionId)) turnOffRow(row, PERSON_SPOKE);
    } catch { /* never throws */ }
  }
}

const asking = (personId: string, sessionId: string): boolean =>
  liveCodingMessages(listCodingMessages(personId, sessionId)).some((m) => m.parts.some((p) => p.type === "question" && p.answered === undefined)) || pendingRequestsFor(personId, sessionId).length > 0;

/** A failure card was just written for this session. If the switch is on and every limit holds, start the one fix turn (`start` is the Fix it tap's own function); otherwise leave the card to
 *  the person. Never throws. Returns true when a turn was started. */
export function maybeAutoFix(person: PersonRow, row: PullRequestRow, sessionId: string, start: () => { turn_id: string }): boolean {
  try {
    try { requirePullRequestAccess(person); } catch { const r = db.select().from(codingPullRequests).where(eq(codingPullRequests.id, row.id)).get(); if (r?.autoFixOnAt != null) turnOffRow(r, NO_ACCESS); return false; }
    const fresh = getPullRequest(person, row.id);
    if (!fresh || fresh.autoFixOnAt === null) return false; // off, or another pull request: it never inherits the switch
    if (userMessages(person.id, sessionId) > baselineOf(fresh, sessionId)) { turnOffRow(fresh, PERSON_SPOKE); return false; }
    const session = getSessionRow(person.id, sessionId);
    if (!session || !START_STATES.includes(session.state) || asking(person.id, sessionId)) return false; // the card waits for the person as usual
    if (fresh.fixAttempts >= MAX_AUTO_FIX_ATTEMPTS) {
      turnOffRow(fresh, `Fix by itself tried ${MAX_AUTO_FIX_ATTEMPTS} times on this pull request and is now off. The checks still fail: tap Fix it to try once more, or look at them yourself.`);
      return false;
    }
    // Count first, so a submitted turn is always counted; give the attempt back only when nothing was submitted.
    const before = userMessages(person.id, sessionId);
    const count = (n: number) => upsertPullRequest(person, { url: fresh.url, number: fresh.number, draft: fresh.draft, connectionId: fresh.connectionId, hostKind: fresh.hostKind, fixAttempts: n });
    count(fresh.fixAttempts + 1);
    let submitted = true;
    try { start(); } catch { submitted = userMessages(person.id, sessionId) > before; if (!submitted) count(fresh.fixAttempts); }
    baselines.set(fresh.id, userMessages(person.id, sessionId)); // the fix message is Home's, not the person's
    return submitted;
  } catch { return false; }
}
