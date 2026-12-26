// CODE-PR-05 (docs/design/code-pr-ci-loop-2026-12-25.md 3.3, 3.4, 3.6): the checks watcher. After a push of a branch that has a stored pull request, the core job
// `coding.checks_watch` (every minute, quiet) reads the checks through the one reader (lib/codingChecks.ts) on a paced schedule, turns each answer into a `checks` part in the
// session's transcript, and on a failure raises the existing `coding.needs_you` with a "Fix it" card. Fix it is the person's tap and goes through `submitTurn`; the model never
// starts a fix by itself here; the only automatic start is the person's own per-session switch (lib/codingChecksAutoFix.ts, CODE-PR-07).
// Rules this file keeps: adults who may still use Code, own sessions only, rechecked at every poll (`requirePullRequestAccess`, no second copy); every host call is the reader's
// (guarded fetch, the person's token, redirectCap 0, one pacing bucket); a failed poll never throws; log lines carry counts only (rule 6a: no title, link, id or check name).
import { and, desc, eq, inArray } from "drizzle-orm";
import { db } from "@/db";
import { codingEvents, codingPullRequests, codingWorktrees, people } from "@/db/schema";
import { consumeGitHostBucket, readChecks, type CheckItem, type CheckState, type ItemState, type ChecksResult } from "@/lib/codingChecks";
import { pullRequestForSession, pullRequestForWorktree, requirePullRequestAccess, upsertPullRequest } from "@/lib/codingPullRequestStore";
import { CodingSessionError, getSessionRow, updateSession } from "@/lib/codingSessions";
import { appendCodingMessage, listCodingMessages, replaceCodingMessageParts, type CodingPart, liveCodingMessages } from "@/lib/codingTranscript";
import { markSessionTainted, pendingRequestsFor } from "@/lib/codingBridge";
import { redactCredentials } from "@/lib/codingRedact";
import { renderDataContextLine } from "@/lib/turnMachine/messages";
import type { ContextItem } from "@/lib/turnMachine/contract";
import { submitTurn } from "@/lib/codingTurns";
import { __resetAutoFixForTests, autoFixWatchEnded, maybeAutoFix, sweepAutoFix } from "@/lib/codingChecksAutoFix";
import { recordCodingEvent } from "@/lib/codingEvents";
import { newCodingRequestId } from "@/lib/id";
import { appendLogLine } from "@/lib/log";
import { trigger } from "@/lib/notifications";
import type { PersonRow } from "@/types";

type ChecksPart = Extract<CodingPart, { type: "checks" }>;
type KitStatus = ChecksPart["kit_status"];

export const WATCH_LIMIT_MS = 6 * 60 * 60_000; // stop watching a pushed head after six hours
export const NONE_GRACE_MS = 5 * 60_000; // `none` counts as pending for five minutes after a push, then reads "No checks"
const SCHEDULE_MS = [30_000, 60_000, 120_000, 300_000]; // first read 30 seconds after a push, then 1, 2 and 5 minutes (5 at most)
const MAX_PAUSE_MS = 2 * 60 * 60_000;
const FIX_CAP = 20_000;
const IDLE_STATES = ["idle", "done", "needs_you"];

/** Architect condition 4: every state maps to a kit `Status` kind and a word of our own, never the kit's default label. */
export function checkAppearance(state: CheckState | ItemState | "stopped"): { status: KitStatus; word: string } {
  switch (state) {
    case "passing": return { status: "online", word: "Passing" };
    case "skipped": return { status: "online", word: "Skipped" };
    case "failing": return { status: "offline", word: "Failing" };
    case "pending": return { status: "maintenance", word: "Running" };
    case "none": return { status: "maintenance", word: "No checks" };
    case "stopped": return { status: "degraded", word: "Not watching" };
    default: return { status: "degraded", word: "Not read" };
  }
}

interface Entry { pushedAt: number; step: number; nextAt: number; etag: string | null; done: boolean; owed: { head: string; items: CheckItem[] } | null }
const entries = new Map<string, Entry>(); // by pull request id; kept in memory, rebuilt (bounded by the six hours) after a restart
const fixing = new Map<string, string>(); // session id -> person id, for a fix turn Fix it (or auto-fix) started; the tick reads its result when the turn is over
const declined = new Map<string, string>(); // pull request id -> row.updatedAt when adopt said no; asked again only when the row changes
const pauses = new Map<string, { until: number; streak: number }>(); // by connection id: a rate limit stops every read for that connection
export function __resetChecksWatchForTests(): void { __resetAutoFixForTests(); entries.clear(); pauses.clear(); declined.clear(); fixing.clear(); rebuilt = false; }

type Row = typeof codingPullRequests.$inferSelect;
const personOf = (id: string): PersonRow | undefined => db.select().from(people).where(eq(people.id, id)).get() as PersonRow | undefined;
const parts = (m: { parts: CodingPart[] }) => m.parts;

/** The session a pull request belongs to for this watcher: its own, or its worktree's. Only the owner's own session counts. */
function sessionIdOf(row: Row): string | null {
  const sid = row.sessionId ?? (row.worktreeId ? db.select({ s: codingWorktrees.sessionId }).from(codingWorktrees).where(eq(codingWorktrees.id, row.worktreeId)).get()?.s ?? null : null);
  return sid && getSessionRow(row.personId, sid) ? sid : null;
}

/** `https://host/owner/repo/pull/7` (GitHub) or `/pulls/7` (Gitea) into the reader's address parts. */
function addressOf(row: Row): { host: string; owner: string; repo: string } | null {
  try { const u = new URL(row.url); const [owner, repo] = u.pathname.split("/").filter(Boolean); return owner && repo ? { host: u.host.toLowerCase(), owner, repo } : null; } catch { return null; }
}

const find = (personId: string, sessionId: string, pick: (p: ChecksPart) => boolean): { messageId: string; parts: CodingPart[]; part: ChecksPart; at: string } | null => {
  for (const m of liveCodingMessages(listCodingMessages(personId, sessionId)).reverse()) { // turns a rewind hides are not live
    const hit = parts(m).find((p): p is ChecksPart => p.type === "checks" && pick(p));
    if (hit) return { messageId: m.id, parts: m.parts, part: hit, at: m.created_at };
  }
  return null;
};
const reported = (personId: string, sessionId: string, head: string, state: string): boolean => find(personId, sessionId, (p) => p.head === head && p.state === state && p.status !== "stopped" && p.status !== "superseded") !== null;

/** A push of a session's (or worktree's) branch that has a stored open pull request starts a fresh watch: first read in 30 seconds. False when there is nothing to watch or it is not this person's. */
export function noteBranchPushed(person: PersonRow, ref: { sessionId?: string | null; worktreeId?: string | null }, now: number = Date.now()): boolean {
  try {
    requirePullRequestAccess(person);
    let row: Row | null = null;
    if (ref.sessionId) {
      if (!getSessionRow(person.id, ref.sessionId)) return false;
      row = pullRequestForSession(person, ref.sessionId);
      if (!row) { const wt = db.select().from(codingWorktrees).where(eq(codingWorktrees.sessionId, ref.sessionId)).get(); row = wt && wt.personId === person.id ? pullRequestForWorktree(person, wt.id) : null; }
    } else if (ref.worktreeId) row = pullRequestForWorktree(person, ref.worktreeId);
    if (!row || row.state !== "open") return false;
    // A session push already wrote its own event; a worktree push has none, so the stored push time the restart reads is written here.
    if (ref.worktreeId && !ref.sessionId) { const sid = sessionIdOf(row); if (sid) recordCodingEvent({ sessionId: sid, personId: person.id, kind: "push", detail: { branch: "worktree" } }); }
    upsertPullRequest(person, { url: row.url, number: row.number, draft: row.draft, connectionId: row.connectionId, hostKind: row.hostKind, checks: { state: "pending", items: [] }, checkedAt: null });
    entries.set(row.id, { pushedAt: now, step: 1, nextAt: now + SCHEDULE_MS[0]!, etag: null, done: false, owed: null });
    return true;
  } catch { return false; }
}

/** "Check again": watch this session's pull request again right now (after a stop, a scope refusal or the six hours). Owner and adults only; one token from the shared host bucket, so a
 *  tap cannot outrun the pacing. False when the session has no open pull request. */
export function checkAgain(person: PersonRow, sessionId: string, now: number = Date.now()): boolean {
  ownSession(person, sessionId);
  const row = pullRequestForSession(person, sessionId);
  const address = row ? addressOf(row) : null;
  if (!row || row.state !== "open" || !address) return false;
  if (!consumeGitHostBucket(row.connectionId, address.host)) throw new CodingSessionError("busy", "Home is pacing its requests to the git host. Wait a few seconds and check again.");
  entries.set(row.id, { pushedAt: now - NONE_GRACE_MS - 1, step: 1, nextAt: now, etag: null, done: false, owed: null });
  declined.delete(row.id);
  return true;
}

const stamp = (now: number) => new Date(now).toISOString();
const itemWire = (i: CheckItem, withDetail: boolean): ChecksPart["items"][number] => {
  const look = checkAppearance(i.state);
  return { name: i.name, state: i.state, kit_status: look.status, word: look.word, ...(i.link ? { link: i.link } : {}), ...(withDetail && i.detail ? { detail: i.detail } : {}) };
};

export function partFor(row: Row, head: string, state: ChecksPart["state"], status: ChecksPart["status"], items: CheckItem[], message?: string): ChecksPart {
  const look = checkAppearance(status === "stopped" ? "stopped" : state);
  return { type: "checks", request_id: newCodingRequestId(), pull_request: row.number, head, state, status, kit_status: look.status, word: look.word, ...(message ? { message } : {}), items: items.map((i) => itemWire(i, state === "failing")) };
}
const write = (row: Row, sessionId: string, part: ChecksPart): void => { appendCodingMessage({ sessionId, personId: row.personId, role: "system", parts: [part] }); };

/** The failure card: a part, the waiting state and the one notification. A session that is working (or queued, paused, blocked) gets it when it is next idle. True once raised. */
function raise(person: PersonRow, row: Row, sessionId: string, head: string, items: CheckItem[], counts: Counts): boolean {
  const session = getSessionRow(person.id, sessionId);
  if (!session) return true; // gone: nothing to raise
  if (!IDLE_STATES.includes(session.state)) return false;
  if (reported(person.id, sessionId, head, "failing")) return true;
  write(row, sessionId, partFor(row, head, "failing", "waiting", items));
  updateSession(sessionId, { state: "needs_you" });
  void trigger("coding.needs_you", { session: sessionId }, { personId: person.id }).catch(() => undefined); // rule 6a: no session name, repository or check name in the line
  counts.raised++;
  maybeAutoFix(person, row, sessionId, () => fixFailedChecks(person, sessionId)); // CODE-PR-07: only when the person turned it on for this session; the same function the Fix it tap runs
  return true;
}

// Still the fix turn's: running, waiting on a question, paused, or blocked (a blocked run needs the person; its own card says so, and this card stays honest: no push card, no "no changes").
const RUNNING = ["queued", "starting", "working", "needs_you", "paused", "blocked"];
let rebuilt = false; // after a start, the cards left at "fixing" are found once from the stored transcripts of the open pull requests (the list in memory is gone)
/** A fix turn that has ended: with changes recorded after it, one "Fix is ready: push it" card (needs you, one notification); without, a plain note and Fix it stays available. Never pushes: the card
 *  offers the existing confirmed push (`POST /api/code/sessions/{id}/push` with `confirm: true`), which is the one push implementation. */
function sweepFixTurns(counts: Counts): void {
  if (!rebuilt) {
    rebuilt = true;
    for (const row of db.select().from(codingPullRequests).where(eq(codingPullRequests.state, "open")).all()) {
      const sid = sessionIdOf(row);
      if (sid && !fixing.has(sid) && find(row.personId, sid, (p) => p.status === "fixing")) fixing.set(sid, row.personId);
    }
  }
  for (const [sessionId, personId] of [...fixing]) {
    const person = personOf(personId); const session = person ? getSessionRow(personId, sessionId) : null;
    if (!person || !session) { fixing.delete(sessionId); continue; }
    try { requirePullRequestAccess(person); } catch { continue; } // not admitted right now: leave it until they are, or the process ends
    if (RUNNING.includes(session.state)) continue; // the fix turn is still going, or waits on a question
    const card = find(personId, sessionId, (p) => p.status === "fixing");
    fixing.delete(sessionId);
    if (!card) continue;
    const after = card.part.fix_after_seq ?? 0;
    const changed = listCodingMessages(personId, sessionId).some((m) => m.seq > after && parts(m).some((p) => p.type === "changes" && p.total > 0)) || (session.changes?.files ?? 0) > (card.part.fix_files_before ?? Number.MAX_SAFE_INTEGER);
    const base = { type: "checks" as const, request_id: newCodingRequestId(), pull_request: card.part.pull_request, head: card.part.head, state: card.part.state, items: card.part.items.map((i) => ({ name: i.name, state: i.state, kit_status: i.kit_status, word: i.word, ...(i.link ? { link: i.link } : {}) })) };
    if (changed) {
      setCardStatus(person, card, "fixed");
      appendCodingMessage({ sessionId, personId, role: "system", parts: [{ ...base, status: "ready", kit_status: "maintenance", word: "Fix ready", message: "The fix is ready. Look at the changes, then push the branch from this card.", action: "push" }] });
      updateSession(sessionId, { state: "needs_you" });
      void trigger("coding.needs_you", { session: sessionId }, { personId }).catch(() => undefined); // rule 6a: counts only in the log, no names in the line
      counts.raised++;
    } else {
      setCardStatus(person, card, "waiting"); // the failed card is open again: Fix it can run again
      appendCodingMessage({ sessionId, personId, role: "system", parts: [{ ...base, status: "info", kit_status: "degraded", word: "No changes", message: "The fix turn finished without changing any files, so there is nothing to push. Try Fix it again, or look at the failure yourself." }] });
      updateSession(sessionId, { state: "needs_you" });
    }
  }
}

interface Counts { polled: number; stopped: number; raised: number }

/** One tick of the core job at `now`. Never throws; `idle` is true when nothing was due. */
export async function runChecksWatch(now: number = Date.now()): Promise<{ idle: boolean }> {
  const counts: Counts = { polled: 0, stopped: 0, raised: 0 };
  try {
    sweepAutoFix();
    sweepFixTurns(counts);
    const open = db.select().from(codingPullRequests).where(eq(codingPullRequests.state, "open")).all();
    const ids = new Set(open.map((r) => r.id));
    for (const id of [...entries.keys()]) if (!ids.has(id)) { entries.delete(id); autoFixWatchEnded(id); }
    for (const id of [...declined.keys()]) if (!ids.has(id)) declined.delete(id);
    for (const row of open) {
      try {
        if (!entries.has(row.id) && declined.get(row.id) !== row.updatedAt) { if (!adopt(row, now)) declined.set(row.id, row.updatedAt); }
        await tickOne(row, entries.get(row.id), now, counts);
      } catch { counts.stopped += 0; /* a failed poll never fails anything else */ }
    }
  } catch { /* the job must never throw */ }
  if (counts.polled + counts.stopped + counts.raised > 0) appendLogLine(`coding checks_watch polled=${counts.polled} stopped=${counts.stopped} raised=${counts.raised}`);
  return { idle: counts.polled + counts.stopped + counts.raised === 0 };
}

/** After a restart the in-memory schedule is gone. The six-hour deadline comes from the stored push time, not from the restart: the newest `push` or `pull_request` event of the session
 *  (`coding_events.at`, written when the branch was pushed). No such event, or one older than six hours, means the watch is not resumed. Unfinished pull requests only; a failed one is re-raised if the card was never written. */
function adopt(row: Row, now: number): boolean {
  const sessionId = sessionIdOf(row);
  if (!sessionId || !["pending", "none", "unknown", "failing"].includes(row.checks.state)) return false;
  const event = db.select({ at: codingEvents.at }).from(codingEvents).where(and(eq(codingEvents.sessionId, sessionId), inArray(codingEvents.kind, ["push", "pull_request"]))).orderBy(desc(codingEvents.at)).limit(1).get();
  const pushedAt = event ? Date.parse(event.at) : NaN;
  if (!Number.isFinite(pushedAt) || now - pushedAt > WATCH_LIMIT_MS) return false;
  // A stop written after the last push stays a stop until "Check again" (or a newer push): the restart must not resume it or write a second card.
  const newest = find(row.personId, sessionId, () => true);
  if (newest && newest.part.status === "stopped" && Date.parse(newest.at) >= pushedAt) return false;
  const failing = row.checks.state === "failing";
  entries.set(row.id, { pushedAt, step: 1, nextAt: now, etag: null, done: failing, owed: failing && row.headSha ? { head: row.headSha, items: row.checks.items.map((i) => ({ name: i.name, state: i.state, link: i.link ?? null })) } : null });
  return true;
}

async function tickOne(row: Row, entry: Entry | undefined, now: number, counts: Counts): Promise<void> {
  if (!entry || (entry.done && !entry.owed)) return;
  if (now - entry.pushedAt > WATCH_LIMIT_MS) { entries.delete(row.id); counts.stopped++; autoFixWatchEnded(row.id); return; } // six hours: no more calls
  const person = personOf(row.personId);
  if (!person) { entries.delete(row.id); autoFixWatchEnded(row.id); return; }
  try { requirePullRequestAccess(person); } catch { return; } // Coding off or paused, a minor, a disabled person: zero host calls, rechecked every tick
  const sessionId = sessionIdOf(row);
  if (!sessionId) { entries.delete(row.id); autoFixWatchEnded(row.id); return; } // own sessions only
  if (entry.owed) { if (raise(person, row, sessionId, entry.owed.head, entry.owed.items, counts)) entry.owed = null; return; }
  if (now < entry.nextAt) return;
  const pause = pauses.get(row.connectionId);
  if (pause && now < pause.until) return;
  const address = addressOf(row);
  if (!address) { entries.delete(row.id); autoFixWatchEnded(row.id); return; }
  const result = await readChecks(person, { connectionId: row.connectionId, hostKind: row.hostKind, ...address, headSha: row.headSha ?? "", number: row.number, etag: entry.etag });
  counts.polled++;
  apply(person, row, entry, sessionId, result, now, counts);
}

function schedule(entry: Entry, now: number, atLeastMs = 0): void {
  entry.nextAt = now + Math.max(SCHEDULE_MS[Math.min(entry.step, SCHEDULE_MS.length - 1)]!, atLeastMs);
  entry.step = Math.min(entry.step + 1, SCHEDULE_MS.length - 1);
}

/** A result for a newer head: every older waiting card is set aside (`superseded`), so "Checks failed" clears, and the waiting state goes with it when nothing else waits on the person. */
function supersede(person: PersonRow, sessionId: string, head: string): void {
  let changed = false;
  for (const m of listCodingMessages(person.id, sessionId)) {
    if (!m.parts.some((p) => p.type === "checks" && (p.status === "waiting" || p.status === "ready") && p.head !== head)) continue;
    replaceCodingMessageParts(person.id, m.id, m.parts.map((p) => (p.type === "checks" && (p.status === "waiting" || p.status === "ready") && p.head !== head ? { ...p, status: "superseded" as const } : p))); changed = true;
  }
  if (changed) releaseWaiting(person, sessionId);
}
/** Clears `needs_you` when nothing else (a question, a held request, another waiting card) waits on the person. */
function releaseWaiting(person: PersonRow, sessionId: string): void {
  const session = getSessionRow(person.id, sessionId); if (!session || session.state !== "needs_you") return;
  const messages = listCodingMessages(person.id, sessionId);
  const asking = messages.some((m) => parts(m).some((p) => p.type === "question" && p.answered === undefined));
  const card = messages.some((m) => parts(m).some((p) => p.type === "checks" && (p.status === "waiting" || p.status === "ready")));
  if (!asking && !card && pendingRequestsFor(person.id, sessionId).length === 0) updateSession(sessionId, { state: "idle" });
}

function apply(person: PersonRow, row: Row, entry: Entry, sessionId: string, res: ChecksResult, now: number, counts: Counts): void {
  if (res.stop === "rate") {
    const prev = pauses.get(row.connectionId); const streak = prev ? prev.streak + 1 : 0;
    const wait = Math.min(MAX_PAUSE_MS, (res.retryAfterMs ?? 15 * 60_000) * 2 ** streak);
    pauses.set(row.connectionId, { until: now + wait, streak }); entry.nextAt = now + wait; return;
  }
  if (res.stop) { // scope, auth or gone: stop watching this pull request until Check again, and say in plain words what to do
    entry.done = true; counts.stopped++;
    autoFixWatchEnded(row.id); // its line goes first, so the stop below stays the newest part
    const kept = row.checks.items.map((i) => ({ name: i.name, state: i.state, link: i.link ?? null }));
    upsertPullRequest(person, { url: row.url, number: row.number, draft: row.draft, connectionId: row.connectionId, hostKind: row.hostKind, checks: { state: "unknown", items: row.checks.items }, checkedAt: stamp(now) });
    write(row, sessionId, partFor(row, row.headSha ?? "", "unknown", "stopped", kept, res.message ?? "Home stopped watching the checks. Open Check again once your git connection is fixed."));
    return;
  }
  pauses.delete(row.connectionId);
  if (res.state === "unknown" && res.message && !res.notModified) { schedule(entry, now, res.retryAfterMs ?? 0); return; } // a read that failed changes nothing and tries again on schedule
  if (res.notModified) { schedule(entry, now); upsertPullRequest(person, { url: row.url, number: row.number, draft: row.draft, connectionId: row.connectionId, hostKind: row.hostKind, checkedAt: stamp(now) }); return; }
  if (res.etag !== undefined) entry.etag = res.etag;
  if (res.pullState !== "open") {
    entry.done = true; counts.stopped++; autoFixWatchEnded(row.id);
    upsertPullRequest(person, { url: row.url, number: row.number, draft: row.draft, connectionId: row.connectionId, hostKind: row.hostKind, state: res.pullState, checkedAt: stamp(now) });
    return;
  }
  const head = res.headSha ?? row.headSha ?? "";
  if (head) supersede(person, sessionId, head);
  const state: CheckState = res.state === "none" && now - entry.pushedAt < NONE_GRACE_MS ? "pending" : res.state; // architect condition 1
  const items = res.items.map((i) => ({ name: i.name, state: i.state, ...(i.link ? { link: i.link } : {}) }));
  upsertPullRequest(person, { url: row.url, number: row.number, draft: row.draft, connectionId: row.connectionId, hostKind: row.hostKind, headSha: head || null, checks: { state, items }, checkedAt: stamp(now) });
  if (state === "pending" || state === "unknown") { schedule(entry, now, res.retryAfterMs ?? 0); return; }
  entry.done = true; // every check has finished: watching stops until the next push
  if (state === "failing") { if (!raise(person, row, sessionId, head, res.items, counts)) entry.owed = { head, items: res.items }; return; }
  if (!reported(person.id, sessionId, head, state)) write(row, sessionId, partFor(row, head, state, "info", res.items)); // "Checks pass" or "No checks"
}

// ---- the person's two taps on the failure card ----

const waitingCard = (person: PersonRow, sessionId: string) => find(person.id, sessionId, (p) => p.status === "waiting");
const openCard = (person: PersonRow, sessionId: string) => find(person.id, sessionId, (p) => p.status === "waiting" || p.status === "ready");
function ownSession(person: PersonRow, sessionId: string) {
  requirePullRequestAccess(person);
  const session = getSessionRow(person.id, sessionId);
  if (!session) throw new CodingSessionError("not_found", "That session was not found. It may have been deleted.");
  return session;
}
const setCardStatus = (person: PersonRow, card: NonNullable<ReturnType<typeof waitingCard>>, status: ChecksPart["status"], extra: Partial<ChecksPart> = {}) =>
  replaceCodingMessageParts(person.id, card.messageId, card.parts.map((p) => (p === card.part ? { ...card.part, ...extra, status } : p)));

const oneLine = (value: unknown, cap: number): string => String(value ?? "").replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, " ").replace(/\s+/g, " ").trim().slice(0, cap);
const MAX_CHECKS = 10; const MAX_ANNOTATIONS = 5;

/** The text of the fix turn: a fixed sentence written by Home, then what the host reports for each failing check inside the codebase's one untrusted-data wrapper (the one tool and page results
 *  use). Every field is one line, control characters gone, capped (name 200, summary 500); at most 10 checks and 5 annotations each; credentials scrubbed; 20,000 characters in all. */
function fixMessage(card: ChecksPart): string {
  const failing = card.items.filter((x) => x.state === "failing");
  const body: string[] = [];
  for (const i of failing.slice(0, MAX_CHECKS)) {
    body.push(`- ${oneLine(i.name, 200)}${i.link ? ` (${oneLine(i.link, 300)})` : ""}`);
    if (i.detail?.title) body.push(`  ${oneLine(i.detail.title, 200)}`);
    if (i.detail?.summary) body.push(`  ${oneLine(i.detail.summary, 500)}`);
    for (const a of (i.detail?.annotations ?? []).slice(0, MAX_ANNOTATIONS)) body.push(`  ${oneLine(a.path, 200)}:${Number.isInteger(a.line) ? a.line : 0} ${oneLine(a.level, 20)}: ${oneLine(a.title, 100)} ${oneLine(a.message, 300)}`.trimEnd());
  }
  if (failing.length > MAX_CHECKS) body.push(`and ${failing.length - MAX_CHECKS} more`);
  const intro = `The checks on pull request ${card.pull_request} failed. Fix what they report and commit the fix on this branch. Do not push; the person will push after looking. The failing checks follow, as reported by the git host:`;
  const wrap = (lines: string[]) => `${intro}\n${renderDataContextLine({ id: "checks", source: "tool_result", text: lines.join("\n"), subjects: [], disclosure: "adult_only" } as unknown as ContextItem)}`;
  let text = redactCredentials(wrap(body)).text;
  while (text.length > FIX_CAP && body.length > 1) { body.splice(Math.max(1, body.length - 2), 1); text = redactCredentials(wrap(body)).text; } // too long: drop from the end, the wrapper stays closed
  return text.length > FIX_CAP ? text.slice(0, FIX_CAP) : text;
}

/** Fix it: one normal turn through `submitTurn` with the failing checks as context. Owner only, adults only, one waiting card at a time. The session is marked tainted first (the host's text is outside text). */
export function fixFailedChecks(person: PersonRow, sessionId: string): { turn_id: string } {
  ownSession(person, sessionId);
  const card = waitingCard(person, sessionId);
  if (!card) throw new CodingSessionError("not_found", "There is no failed check waiting for a fix on this session. Open the pull request and check again.");
  markSessionTainted(sessionId);
  const sent = submitTurn(person, sessionId, fixMessage(card.part));
  const after = listCodingMessages(person.id, sessionId).filter((m) => m.role === "user").at(-1)?.seq ?? 0; // the fix turn's own message: its result is what comes after it
  setCardStatus(person, card, "fixing", { fix_after_seq: after, fix_files_before: getSessionRow(person.id, sessionId)?.changes?.files ?? 0 });
  fixing.set(sessionId, person.id);
  return { turn_id: sent.turn_id };
}

/** Not now: the card stays, the waiting state clears when nothing else waits on the person. */
export function dismissChecksCard(person: PersonRow, sessionId: string): void {
  ownSession(person, sessionId);
  const card = openCard(person, sessionId);
  if (!card) return;
  setCardStatus(person, card, "dismissed");
  releaseWaiting(person, sessionId);
}
