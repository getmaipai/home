// CODE-PR-07 (docs/design/code-pr-ci-loop-2026-12-25.md 3.5): "Fix failing checks by itself". OFF by default, per session, set only by the owning adult's own confirmed tap
// (routes/codingSessions.ts, `confirm: true`). The model, a tool call, a turn's output and a setting default cannot set or read it. When on, the checks watcher hands this file a fresh
// failure card; this file decides whether the same fix turn the "Fix it" tap starts may start now, and the watcher's own `fixFailedChecks` starts it (one implementation, passed in as `start`).
// What this file never does: it makes no host call, runs no git command, and changes nothing about the pull request. The fix turn ends in commits the person reviews; the note says "It never
// pushes", and `fixFailedChecks` tells the worker not to push. Limits: 3 attempts per pull request (the stored `fix_attempts`), one turn at a time, only an idle session with nothing else waiting.
// It turns itself off, with one plain `checks` line, after 3 attempts, on a scope stop or any other end of the watch, when the person sends their own message, and when Coding is off or the
// person is no longer admitted. The switch lives in memory only (the note names no column, and a restart turning it off is the safe side). Log lines: none here (rule 6a).
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { codingPullRequests, codingWorktrees, people } from "@/db/schema";
import { getPullRequest, pullRequestForSession, requirePullRequestAccess, upsertPullRequest, type PullRequestRow } from "@/lib/codingPullRequestStore";
import { CodingSessionError, getSessionRow } from "@/lib/codingSessions";
import { appendCodingMessage, listCodingMessages } from "@/lib/codingTranscript";
import { pendingRequestsFor } from "@/lib/codingBridge";
import { newCodingRequestId } from "@/lib/id";
import type { PersonRow } from "@/types";

export const MAX_AUTO_FIX_ATTEMPTS = 3;
const START_STATES = ["idle", "needs_you"]; // never working, queued, starting, paused, blocked, done, failed or archived

/** session id -> the owner and how many messages of the person's the thread held when the switch was last set or an automatic fix was sent. A later one means the person spoke. `prId` binds the switch to the one pull request it was turned on for (null until the watcher first sees one for the session); another pull request never inherits it. */
const on = new Map<string, { personId: string; users: number; prId: string | null }>();
export function __resetAutoFixForTests(): void { on.clear(); }

const userMessages = (personId: string, sessionId: string): number => listCodingMessages(personId, sessionId).filter((m) => m.role === "user").length;
const personOf = (id: string): PersonRow | undefined => db.select().from(people).where(eq(people.id, id)).get() as PersonRow | undefined;

function ownSession(person: PersonRow, sessionId: string): void {
  requirePullRequestAccess(person);
  if (!getSessionRow(person.id, sessionId)) throw new CodingSessionError("not_found", "That session was not found. It may have been deleted.");
}

function worktreePullRequest(personId: string, sessionId: string) {
  const wt = db.select().from(codingWorktrees).where(eq(codingWorktrees.sessionId, sessionId)).get();
  return wt && wt.personId === personId ? db.select().from(codingPullRequests).where(eq(codingPullRequests.worktreeId, wt.id)).get() ?? null : null;
}

/** The person's own tap. Owner and adults only; another person's, an admin's and an unknown session all read "not found". */
export function enableAutoFix(person: PersonRow, sessionId: string, confirm: true): { enabled: true } {
  if (confirm !== true) throw new CodingSessionError("not_allowed", "Fix by itself needs your own confirmation. Tap it in the session to turn it on.");
  ownSession(person, sessionId);
  const open = pullRequestForSession(person, sessionId) ?? worktreePullRequest(person.id, sessionId);
  on.set(sessionId, { personId: person.id, users: userMessages(person.id, sessionId), prId: open && open.state === "open" ? open.id : null });
  return { enabled: true };
}

/** Turning it off needs no confirmation. */
export function disableAutoFix(person: PersonRow, sessionId: string): { enabled: false } {
  ownSession(person, sessionId);
  on.delete(sessionId);
  return { enabled: false };
}

export function autoFixState(person: PersonRow, sessionId: string): { enabled: boolean } {
  ownSession(person, sessionId);
  return { enabled: on.get(sessionId)?.personId === person.id };
}

/** Off, with one plain line in the thread (nothing in it but words: no title, link, check or repository). */
export function turnOffAutoFix(sessionId: string, personId: string, message: string, pullRequest = 0): void {
  if (!on.delete(sessionId)) return;
  try {
    if (!getSessionRow(personId, sessionId)) return;
    appendCodingMessage({ sessionId, personId, role: "system", parts: [{ type: "checks", request_id: newCodingRequestId(), pull_request: pullRequest, head: "", state: "unknown", status: "info", kit_status: "degraded", word: "Fix by itself is off", message, items: [] }] });
  } catch { /* a failed line never fails the watcher */ }
}

const ENDED = "Fix by itself is off because Home stopped watching the checks on this pull request. Turn it on again when you want it.";
/** The watch of one pull request ended or was dropped for any reason: the switch bound to it goes with it. */
export function autoFixWatchEnded(prId: string, pullRequest = 0): void {
  for (const [sessionId, st] of [...on]) if (st.prId === prId) turnOffAutoFix(sessionId, st.personId, ENDED, pullRequest);
}
/** The watcher reads this session's pull request: a switch not yet bound binds to it now. */
export function autoFixBind(sessionId: string, personId: string, prId: string): void {
  const st = on.get(sessionId); if (st && st.personId === personId && st.prId === null) st.prId = prId;
}

/** The person sent their own message (the messages route calls this first, so a message that only joins the queue counts too). */
export function autoFixPersonSpoke(person: PersonRow, sessionId: string): void {
  if (on.get(sessionId)?.personId === person.id) turnOffAutoFix(sessionId, person.id, "Fix by itself is off because you sent a message. Turn it on again if you want it.");
}

/** Once per tick: Coding off, a person no longer admitted, or a message the person sent turns it off. */
export function sweepAutoFix(): void {
  for (const [sessionId, st] of [...on]) {
    try {
      const person = personOf(st.personId);
      if (!person) { on.delete(sessionId); continue; }
      try { requirePullRequestAccess(person); } catch { turnOffAutoFix(sessionId, st.personId, "Fix by itself is off because Coding is not available to you right now. Turn it on again once it is."); continue; }
      if (!getSessionRow(person.id, sessionId)) { on.delete(sessionId); continue; }
      if (st.prId) { const pr = db.select({ state: codingPullRequests.state, number: codingPullRequests.number }).from(codingPullRequests).where(eq(codingPullRequests.id, st.prId)).get(); if (!pr || pr.state !== "open") { turnOffAutoFix(sessionId, st.personId, ENDED, pr?.number ?? 0); continue; } }
      if (userMessages(person.id, sessionId) > st.users) turnOffAutoFix(sessionId, st.personId, "Fix by itself is off because you sent a message. Turn it on again if you want it.");
    } catch { /* never throws */ }
  }
}

const asking = (personId: string, sessionId: string): boolean =>
  listCodingMessages(personId, sessionId).some((m) => m.parts.some((p) => p.type === "question" && p.answered === undefined)) || pendingRequestsFor(personId, sessionId).length > 0;

/** A failure card was just written for this session. If the switch is on and every limit holds, start the one fix turn (`start` is the Fix it tap's own function); otherwise leave the card to
 *  the person. Never throws. Returns true when a turn was started. */
export function maybeAutoFix(person: PersonRow, row: PullRequestRow, sessionId: string, start: () => { turn_id: string }): boolean {
  try {
    const st = on.get(sessionId);
    if (!st || st.personId !== person.id) return false;
    if (st.prId !== null && st.prId !== row.id) { turnOffAutoFix(sessionId, person.id, ENDED, row.number); return false; } // another pull request never inherits the switch
    if (st.prId === null) st.prId = row.id;
    if (userMessages(person.id, sessionId) > st.users) { turnOffAutoFix(sessionId, person.id, "Fix by itself is off because you sent a message. Turn it on again if you want it.", row.number); return false; }
    try { requirePullRequestAccess(person); } catch { turnOffAutoFix(sessionId, person.id, "Fix by itself is off because Coding is not available to you right now. Turn it on again once it is.", row.number); return false; }
    const session = getSessionRow(person.id, sessionId);
    if (!session || !START_STATES.includes(session.state) || asking(person.id, sessionId)) return false; // the card waits for the person as usual
    const fresh = getPullRequest(person, row.id) ?? row;
    if (fresh.fixAttempts >= MAX_AUTO_FIX_ATTEMPTS) {
      turnOffAutoFix(sessionId, person.id, `Fix by itself tried ${MAX_AUTO_FIX_ATTEMPTS} times on this pull request and is now off. The checks still fail: tap Fix it to try once more, or look at them yourself.`, row.number);
      return false;
    }
    // Count first, so a submitted turn is always counted; give the attempt back only when nothing was submitted.
    const before = userMessages(person.id, sessionId);
    const count = (n: number) => upsertPullRequest(person, { url: fresh.url, number: fresh.number, draft: fresh.draft, connectionId: fresh.connectionId, hostKind: fresh.hostKind, fixAttempts: n });
    count(fresh.fixAttempts + 1);
    let submitted = true;
    try { start(); } catch { submitted = userMessages(person.id, sessionId) > before; if (!submitted) count(fresh.fixAttempts); }
    st.users = userMessages(person.id, sessionId); // the fix message is Home's, not the person's
    return submitted;
  } catch { return false; }
}
