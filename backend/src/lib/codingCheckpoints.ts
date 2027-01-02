// P2 rewind: a restorable checkpoint of the session's worktree at the end of each turn that changed files, for every worker (local coder, Claude Code, Codex).
// All git runs INSIDE the session sandbox (the agent controls the repository's config and hooks, so never on the host), on a private index file, so the
// person's branch, index and stash are untouched. The snapshot is a commit under refs/maipai/checkpoints/<session>/<id>. Paths the fence denies (dotfiles,
// env, secret, key, config, auth and similar names) are left out of every snapshot and never touched by a restore. Metadata lives in the session's `checkpoints` JSON column.
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { codingSessions } from "@/db/schema";
import { nextHlc } from "@/lib/hlc";
import { newCodingCheckpointId } from "@/lib/id";
import { appendLogLine } from "@/lib/log";
import { CodingSessionError, MAX_CHECKPOINTS, createCodingSession, type CodingSessionWire } from "@/lib/codingSessions";
import type { PersonRow } from "@/types";
import { computerOfEnvironment } from "@/lib/codingComputers";
import { readCodingTranscriptForTurn } from "@/lib/codingTurnTranscript";
import { recordCodingEvent } from "@/lib/codingEvents";
import type { ExecChunk } from "@/lib/codingSandbox";
import { DIFF_BODY_CAP, type BranchDiff } from "@/lib/gitHost";
import { redactCredentials } from "@/lib/codingRedact";
import { SNAPSHOT_EXCLUDES as EXCLUDES } from "@/lib/codingSnapshotExcludes";

type ExecFn = (input: { sessionId: string; argv: string[]; cwd?: string; env?: Record<string, string>; signal: AbortSignal }) => AsyncIterable<ExecChunk>;
let bound: { exec: ExecFn | undefined; start: ((input: { sessionId: string; environmentId: string }) => Promise<void>) | undefined; turnActive: (sessionId: string) => string | null; discard: ((person: PersonRow, sessionId: string) => Promise<unknown>) | undefined } | null = null;
/** Sessions whose restore is running: the session is held (no message starts, no second restore) until it ends. */
const restoring = new Set<string>();
export const isRestoring = (sessionId: string): boolean => restoring.has(sessionId);
export const RESTORE_RUNNING_LINE = "A restore is running for this session. Wait a moment, then send your message.";
export const STILL_WORKING_LINE = "The agent is still working. Stop it or wait for it to finish, then go back.";
/** Holds a session (or a worktree with none) while its files are put back: refused while a turn is queued or running, and no message starts until the returned release runs. */
export function holdForRestore(key: string): () => void {
  if (bound?.turnActive(key)) throw new CodingSessionError("busy", STILL_WORKING_LINE);
  if (restoring.has(key)) throw new CodingSessionError("busy", RESTORE_RUNNING_LINE);
  restoring.add(key);
  return () => { restoring.delete(key); };
}
/** Called by codingTurns when the runtime is set: the sandbox to run git in and the way to ask whether a turn runs. */
export function bindCheckpointSeam(sandbox: unknown | null, turnActive: (sessionId: string) => string | null, discard?: (person: PersonRow, sessionId: string) => Promise<unknown>): void {
  bound = sandbox ? { exec: (sandbox as { exec?: ExecFn }).exec?.bind(sandbox), start: (sandbox as { start?: never }).start ? (i) => (sandbox as { start: (x: typeof i) => Promise<void> }).start(i) : undefined, turnActive, discard } : null;
}

export const CHECKPOINT_MAX_FILES = 2000;
export const CHECKPOINT_MAX_BYTES = 25 * 1024 * 1024;
export const TOO_BIG_LINE = "This message changed more than 2,000 files or 25 MB, so Home did not save a restore point for it. Commit your work to keep it safe.";
const REF = (sessionId: string, id: string): string => `refs/maipai/checkpoints/${sessionId}/${id}`;
const SAFE = /^[A-Za-z0-9_.-]{1,80}$/;

const PRELUDE = `set -f
GD=$(git rev-parse --absolute-git-dir 2>/dev/null) || { echo NOREPO; exit 0; }
IDX="$GD/maipai-checkpoint.index"; export GIT_INDEX_FILE="$IDX"; rm -f "$IDX"; trap 'rm -f "$IDX"' EXIT
HEAD=$(git rev-parse -q --verify HEAD 2>/dev/null || true)
if [ -n "$HEAD" ]; then git read-tree "$HEAD" || exit 5; else git read-tree --empty || exit 5; fi
git add -A -- . ${EXCLUDES.map((e) => `'${e}'`).join(" ")} || exit 5
TREE=$(git write-tree) || exit 5
if [ -n "$HEAD" ]; then BASE=$(git rev-parse "$HEAD^{tree}"); else BASE=$(git hash-object -t tree /dev/null); fi
`;
// args: $1 ref, $2 label, $3 previous tree or "-" (compare) or "!" (force), $4 max files, $5 max bytes
const TAKE = `${PRELUDE}
COUNT=$(git diff-tree -r --no-renames --name-only "$BASE" "$TREE" | wc -l | tr -d ' ')
BYTES=$(git diff-tree -r --no-renames --diff-filter=ACMRT "$BASE" "$TREE" | awk '{print $4}' | git cat-file --batch-check='%(objectsize)' 2>/dev/null | awk '{s+=$1} END{print s+0}')
if [ "$COUNT" -gt "$4" ] || [ "$BYTES" -gt "$5" ]; then echo "TOOBIG"; exit 0; fi
if [ "$3" != "!" ]; then
  if [ "$3" = "-" ]; then [ "$TREE" = "$BASE" ] && { echo SAME; exit 0; }; else [ "$TREE" = "$3" ] && { echo SAME; exit 0; }; fi
fi
C=$(git commit-tree "$TREE" \${HEAD:+-p "$HEAD"} -m "$2") || exit 5
git update-ref "$1" "$C" || exit 5
echo "OK $TREE \${HEAD:--} $COUNT"
`;
// args: $1 target tree, $2 target head or "-"
const RESTORE = `${PRELUDE}
NOW="$TREE"
EX="${EXCLUDES.map((e) => `'${e}'`).join(" ")}"
git cat-file -e "$1^{tree}" 2>/dev/null || { echo MISSING; exit 0; }
git diff-tree -r -z --no-renames --name-only --diff-filter=D "$NOW" "$1" -- . $EX | xargs -0 rm -f --
git read-tree "$1" || exit 5
git diff-tree -r -z --no-renames --name-only --diff-filter=ACMRT "$NOW" "$1" -- . $EX | xargs -0 git checkout-index -f -q --
unset GIT_INDEX_FILE
if [ "$2" != "-" ] && [ -n "$HEAD" ] && [ "$HEAD" != "$2" ] && git merge-base --is-ancestor "$2" "$HEAD" 2>/dev/null; then git reset -q "$2" || exit 5; fi
echo RESTORED
`;

async function run(exec: ExecFn, sessionId: string, script: string, args: string[]): Promise<{ exit: number; out: string }> {
  const abort = new AbortController(); const timer = setTimeout(() => abort.abort(), 60_000); timer.unref?.();
  const env = { GIT_AUTHOR_NAME: "Home", GIT_AUTHOR_EMAIL: "home@localhost", GIT_COMMITTER_NAME: "Home", GIT_COMMITTER_EMAIL: "home@localhost" };
  let exit = -1; let out = "";
  try { for await (const chunk of exec({ sessionId, argv: ["sh", "-c", script, "sh", ...args], cwd: "/workspace", env, signal: abort.signal })) { if ("exit" in chunk) exit = chunk.exit; else if (chunk.stream === "stdout") out += chunk.text; } }
  finally { clearTimeout(timer); }
  return { exit, out: out.trim() };
}

export type CheckpointRow = { id: string; at: string; label: string; files: number; message_id: string | null; turn_id: string | null; kind: "git" | "sandbox"; previous_id: string | null; /** A rewind put the files back before this point, so it is no longer part of the live thread. */ hidden: boolean };
const rowsOf = (sessionId: string) => db.select().from(codingSessions).where(eq(codingSessions.id, sessionId)).get();
const toRow = (c: NonNullable<ReturnType<typeof rowsOf>>["checkpoints"] extends (infer E)[] | null ? E : never): CheckpointRow => ({ id: c.id, at: c.at, label: c.label, files: c.files, message_id: c.git?.message_id ?? null, turn_id: c.git?.turn_id ?? null, kind: c.git ? "git" : "sandbox", previous_id: c.git?.previous_id ?? null, hidden: c.git?.hidden === true });

export function listCheckpoints(sessionId: string): CheckpointRow[] { return (rowsOf(sessionId)?.checkpoints ?? []).map(toRow); }
/** The checkpoint taken when the turn answering this user message ended; null when that turn changed nothing. */
/** The nearest restore point at or before this user message: a quiet turn has none of its own, so the one before it stands in. Null when none exists. */
export function checkpointBefore(sessionId: string, messageId: string): CheckpointRow | null {
  const session = rowsOf(sessionId);
  if (!session || computerOfEnvironment(session.environmentId)) return null;
  const order = readCodingTranscriptForTurn(session.personId, sessionId).filter((m) => m.role === "user").map((m) => m.id);
  const at = order.indexOf(messageId);
  if (at < 0) return null;
  let best: CheckpointRow | null = null; let bestAt = -1;
  for (const c of listCheckpoints(sessionId)) {
    const pos = c.kind === "git" && c.message_id ? order.indexOf(c.message_id) : -1;
    if (!c.hidden && pos >= 0 && pos <= at && pos >= bestAt) { best = c; bestAt = pos; }
  }
  return best;
}
export type CheckpointLookup = { checkpoint: CheckpointRow | null; reason: "none" | "unchanged" | "unsupported" };
export function checkpointFor(sessionId: string, messageId: string): CheckpointLookup {
  const session = rowsOf(sessionId);
  if (!session) return { checkpoint: null, reason: "none" };
  if (computerOfEnvironment(session.environmentId)) return { checkpoint: null, reason: "unsupported" };
  const found = listCheckpoints(sessionId).find((c) => c.message_id === messageId);
  if (found) return { checkpoint: found, reason: "none" };
  // No checkpoint for a message whose turn has ended means that turn changed nothing (or its files were too many to keep: the log says which).
  const isUserMessage = readCodingTranscriptForTurn(session.personId, sessionId).some((m) => m.id === messageId && m.role === "user");
  if (isUserMessage && !bound?.turnActive(sessionId)) return { checkpoint: null, reason: "unchanged" };
  return { checkpoint: null, reason: "none" };
}
export function isGitCheckpoint(sessionId: string, id: string): boolean { return listCheckpoints(sessionId).some((c) => c.id === id && c.kind === "git"); }

type Taken = { id: string; tree: string; head: string | null; files: number } | "same" | "toobig" | null;
async function take(sessionId: string, label: string, previousTree: string, id: string): Promise<Taken> {
  if (!bound?.exec) return null;
  const r = await run(bound.exec, sessionId, TAKE, [REF(sessionId, id), label, previousTree, String(CHECKPOINT_MAX_FILES), String(CHECKPOINT_MAX_BYTES)]);
  if (r.exit !== 0) return null;
  if (r.out === "SAME") return "same";
  if (r.out === "TOOBIG") return "toobig";
  const m = /^OK ([0-9a-f]{40,64}) (\S+) (\d+)$/m.exec(r.out);
  return m ? { id, tree: m[1]!, head: m[2] === "-" ? null : m[2]!, files: Number(m[3]) } : null;
}
function save(sessionId: string, entry: { id: string; at: string; label: string; files: number; git: NonNullable<NonNullable<ReturnType<typeof rowsOf>>["checkpoints"]>[number]["git"] }, protect: string[] = []): string[] {
  const row = rowsOf(sessionId); if (!row) return [];
  // Only the newest "before going back" point stays pinned (undo needs it): a new turn's checkpoint or a newer restore releases the older pin. The cap never evicts a pinned point or one a restore is using.
  const base = (row.checkpoints ?? []).map((c) => (c.git?.pinned && c.id !== entry.id ? { ...c, git: { ...c.git, pinned: false } } : c));
  const kept = [...base, entry]; const dropped: typeof kept = [];
  while (kept.length > MAX_CHECKPOINTS) {
    const at = kept.findIndex((c) => c.id !== entry.id && !c.git?.pinned && !protect.includes(c.id));
    if (at < 0) break;
    dropped.push(...kept.splice(at, 1));
  }
  db.update(codingSessions).set({ checkpoints: kept, updatedAt: new Date().toISOString(), hlc: nextHlc() }).where(eq(codingSessions.id, sessionId)).run();
  return dropped.filter((d) => d.git).map((d) => d.id);
}
async function dropRefs(sessionId: string, ids: string[]): Promise<void> {
  if (!bound?.exec || ids.length === 0) return;
  await run(bound.exec, sessionId, 'for r in "$@"; do git update-ref -d "$r"; done', ids.map((i) => REF(sessionId, i))).catch(() => undefined);
}
/** The newest turn checkpoint still part of the live thread: what the files match right now unless the person edited them. A rewind moves it back. */
const liveTip = (sessionId: string) => [...(rowsOf(sessionId)?.checkpoints ?? [])].reverse().find((c) => c.git && !c.git.hidden && c.git.turn_id !== "restore");
/** After a restore: every turn checkpoint newer than the one restored to is hidden; ones at or before it are live again (so undo brings them back). */
function markLive(sessionId: string, restoredId: string | null): void {
  const row = rowsOf(sessionId); if (!row) return;
  const list = row.checkpoints ?? []; const at = restoredId ? list.findIndex((c) => c.id === restoredId) : -1;
  const next = list.map((c, i) => (c.git && c.git.turn_id !== "restore" && (c.git.hidden === true) !== (i > at) ? { ...c, git: { ...c.git, hidden: i > at } } : c));
  db.update(codingSessions).set({ checkpoints: next, updatedAt: new Date().toISOString(), hlc: nextHlc() }).where(eq(codingSessions.id, sessionId)).run();
}
const lastGit = (sessionId: string) => [...(rowsOf(sessionId)?.checkpoints ?? [])].reverse().find((c) => c.git);

/** Called at the end of every turn. Never throws: a failed checkpoint never fails the turn (reason code only in the log). */
export async function recordTurnCheckpoint(sessionId: string, personId: string, turnId: string): Promise<CheckpointRow | null> {
  try {
    const session = rowsOf(sessionId);
    if (!session || !bound?.exec || computerOfEnvironment(session.environmentId)) return null;
    const prev = liveTip(sessionId);
    const id = newCodingCheckpointId();
    const t = await take(sessionId, "After your message", prev?.git?.tree ?? "-", id);
    if (t === "toobig") { appendLogLine(`coding checkpoint_skipped reason=too_big`); return null; }
    if (!t || t === "same") return null;
    const message = [...readCodingTranscriptForTurn(personId, sessionId)].reverse().find((m) => m.role === "user");
    const entry = { id, at: new Date().toISOString(), label: "After your message", files: t.files, git: { tree: t.tree, head: t.head, message_id: message?.id ?? null, turn_id: turnId, previous_id: prev?.id ?? null } };
    await dropRefs(sessionId, save(sessionId, entry));
    appendLogLine(`coding checkpoint_recorded files=${t.files}`);
    return toRow(entry);
  } catch (e) { appendLogLine(`coding checkpoint_failed reason=${String((e as { reason?: unknown }).reason ?? "error").replace(/[^A-Za-z0-9_]/g, "").slice(0, 40)}`); return null; }
}

type Row = NonNullable<ReturnType<typeof rowsOf>>;
function needRestorable(sessionId: string): { session: Row; exec: ExecFn } {
  const session = rowsOf(sessionId);
  if (!session) throw new CodingSessionError("not_found", "That session was not found. It may have been deleted.");
  if (!bound?.exec || computerOfEnvironment(session.environmentId)) throw new CodingSessionError("not_allowed", "Restore points are not available for this session.");
  return { session, exec: bound.exec };
}
async function resolveTarget(session: Row, exec: ExecFn, id: string, to: "after" | "before" | undefined): Promise<{ tree: string; head: string | null; restoredId: string | null; ref: string | null }> {
  if (!SAFE.test(id)) throw new CodingSessionError("bad_input", "That restore point is not valid. Pick one from the list.");
  const list = session.checkpoints ?? []; const cp = list.find((c) => c.id === id && c.git);
  if (!cp?.git) throw new CodingSessionError("not_found", "That restore point was not found. Pick one from the list.");
  if (to !== "before") return { tree: cp.git.tree, head: cp.git.head, restoredId: cp.id, ref: cp.id };
  const prev = cp.git.previous_id ? list.find((c) => c.id === cp.git!.previous_id && c.git) : undefined;
  if (prev?.git) return { tree: prev.git.tree, head: prev.git.head, restoredId: prev.id, ref: prev.id };
  if (cp.git.head) {
    const r = await run(exec, session.id, 'git rev-parse "$1^{tree}"', [cp.git.head]);
    if (r.exit !== 0 || !r.out) throw new CodingSessionError("not_found", "The starting point of that message is gone, so Home cannot go back before it.");
    return { tree: r.out, head: cp.git.head, restoredId: null, ref: null };
  }
  return { tree: (await run(exec, session.id, "git hash-object -t tree /dev/null", [])).out, head: null, restoredId: null, ref: null };
}
// args: $1 target tree. Lists the files a restore would change (never a protected path).
const PREVIEW = `${PRELUDE}
git cat-file -e "$1^{tree}" 2>/dev/null || { echo MISSING; exit 0; }
LIST=$(git -c core.quotePath=false diff-tree -r --no-renames --name-only "$TREE" "$1" -- . ${EXCLUDES.map((e) => `'${e}'`).join(" ")})
echo "COUNT $(printf '%s\\n' "$LIST" | grep -c .)"
printf '%s\\n' "$LIST" | grep . | head -200
`;
/** A dry run: the files a restore would change, no file touched. */
export async function previewRestore(sessionId: string, id: string, opts: { to?: "after" | "before" } = {}): Promise<{ files: string[]; count: number }> {
  const { session, exec } = needRestorable(sessionId);
  const t = await resolveTarget(session, exec, id, opts.to);
  const r = await run(exec, sessionId, PREVIEW, [t.tree]);
  if (r.exit !== 0 || r.out === "MISSING") throw new CodingSessionError("not_found", "That restore point is no longer in the repository. Pick a newer one.");
  const lines = r.out.split("\n"); const count = Number(/^COUNT (\d+)$/.exec(lines[0] ?? "")?.[1] ?? 0);
  return { files: lines.slice(1).filter(Boolean), count };
}

// args: $1 from tree, $2 to tree. Reads two saved trees only: no file, index or branch is touched, and no diff program from the repository's config runs.
const BETWEEN = (format: string) => `set -f
git cat-file -e "$1^{tree}" 2>/dev/null && git cat-file -e "$2^{tree}" 2>/dev/null || { echo MISSING; exit 0; }
git -c core.quotePath=false diff-tree -r --no-renames --no-ext-diff --no-textconv --no-color ${format} "$1" "$2" -- . ${EXCLUDES.map((e) => `'${e}'`).join(" ")} | head -c ${DIFF_BODY_CAP + 1}
`;
/** What the turn answering the person's last message changed. `available` is false while that turn runs and for sessions with no restore points. */
export async function changesSinceLastMessage(sessionId: string): Promise<BranchDiff & { available: boolean }> {
  const none = { available: false, files: [], diff: "", truncated: false };
  const session = rowsOf(sessionId);
  if (!session || !bound?.exec || computerOfEnvironment(session.environmentId) || bound.turnActive(sessionId)) return none;
  const message = [...readCodingTranscriptForTurn(session.personId, sessionId)].reverse().find((m) => m.role === "user");
  if (!message) return none;
  const found = checkpointFor(sessionId, message.id);
  if (!found.checkpoint) return found.reason === "unchanged" && listCheckpoints(sessionId).some((c) => c.kind === "git") ? { ...none, available: true } : none;
  const to = await resolveTarget(session, bound.exec, found.checkpoint.id, "after");
  const from = await resolveTarget(session, bound.exec, found.checkpoint.id, "before");
  const stat = await run(bound.exec, sessionId, BETWEEN("--numstat"), [from.tree, to.tree]);
  const body = await run(bound.exec, sessionId, BETWEEN("-p -U3"), [from.tree, to.tree]);
  if (stat.out === "MISSING" || body.out === "MISSING") return none;
  const files = stat.out.split("\n").filter(Boolean).slice(0, 2000).map((line) => {
    const [add, del, ...rest] = line.split("\t");
    return { path: rest.join("\t"), additions: Number(add) || 0, deletions: Number(del) || 0, binary: add === "-" };
  });
  const truncated = body.out.length > DIFF_BODY_CAP;
  return { available: true, files, diff: redactCredentials(truncated ? body.out.slice(0, DIFF_BODY_CAP) : body.out).text, truncated };
}

/** Puts the session's worktree back to a checkpoint. Needs `confirm: true`. Refuses while a turn runs; holds the session for the whole restore; saves the state before the restore as its own pinned checkpoint first (undo = restore that one). Only /workspace is touched, never a protected path. */
export async function restoreCheckpoint(sessionId: string, id: string, opts: { to?: "after" | "before"; confirm?: boolean; inHold?: (ids: { restored_id: string | null; before_restore_id: string }) => Promise<void> } = {}): Promise<{ restored_id: string | null; before_restore_id: string | null; files: number }> {
  const { session, exec } = needRestorable(sessionId);
  if (bound!.turnActive(sessionId)) throw new CodingSessionError("busy", "The agent is still working. Stop it or wait for it to finish, then go back to that message.");
  if (restoring.has(sessionId)) throw new CodingSessionError("busy", RESTORE_RUNNING_LINE);
  if (opts.confirm !== true) throw new CodingSessionError("bad_input", "Going back replaces the files in this session's folder. Confirm to continue.");
  restoring.add(sessionId);
  try {
    const t = await resolveTarget(session, exec, id, opts.to);
    const beforeId = newCodingCheckpointId();
    const saved = await take(sessionId, "Before going back", "!", beforeId);
    if (saved === "toobig") throw new CodingSessionError("bad_input", "There are too many changes to save first, so Home did not go back. " + TOO_BIG_LINE);
    if (!saved || saved === "same") throw new CodingSessionError("busy", "Home could not save the current state first, so it did not go back. Try again.");
    const prevGit = lastGit(sessionId);
    await dropRefs(sessionId, save(sessionId, { id: beforeId, at: new Date().toISOString(), label: "Before going back", files: saved.files, git: { tree: saved.tree, head: saved.head, message_id: null, turn_id: "restore", previous_id: prevGit?.id ?? null, pinned: true } }, [id, ...(t.restoredId ? [t.restoredId] : [])]));
    const r = await run(exec, sessionId, RESTORE, [t.tree, t.head ?? "-"]);
    if (r.exit !== 0 || r.out !== "RESTORED") throw new CodingSessionError(r.out === "MISSING" ? "not_found" : "busy", r.out === "MISSING" ? "That restore point is no longer in the repository. Pick a newer one." : "Going back did not finish. Your work before this attempt is saved as \"Before going back\"; try again.");
    if (opts.inHold) {
      // The caller's step (a thread marker) runs while the session is still held, so no message can slip in first. If it fails, the files go back as they were.
      try { await opts.inHold({ restored_id: t.restoredId, before_restore_id: beforeId }); }
      catch {
        await run(exec, sessionId, RESTORE, [saved.tree, saved.head ?? "-"]).catch(() => undefined);
        throw new CodingSessionError("busy", "Going back did not finish, so nothing was changed. Try again.");
      }
    }
    markLive(sessionId, t.restoredId);
    recordCodingEvent({ sessionId, personId: session.personId, kind: "checkpoint_restored", detail: { checkpoint_id: id } });
    appendLogLine(`coding checkpoint_restored`);
    return { restored_id: t.restoredId, before_restore_id: beforeId, files: (session.checkpoints ?? []).find((c) => c.id === id)?.files ?? 0 };
  } finally { restoring.delete(sessionId); }
}

const CHUNK = 48_000;
/** Materializes a checkpoint's state in a NEW session of the same person (own folder, default mode). Approvals, network and mounts are not copied. The state travels as a git bundle through the sandboxes' exec. */
export async function forkFromCheckpoint(person: PersonRow, sessionId: string, id: string, opts: { to?: "after" | "before" } = {}): Promise<CodingSessionWire> {
  const { session, exec } = needRestorable(sessionId);
  if (session.personId !== person.id) throw new CodingSessionError("not_found", "That session was not found. It may have been deleted.");
  if (!bound?.start) throw new CodingSessionError("not_allowed", "Restore points are not available for this session.");
  const t = await resolveTarget(session, exec, id, opts.to);
  let bundle = "";
  if (t.ref) {
    const src = (session.checkpoints ?? []).find((c) => c.id === t.ref)!;
    const r = await run(exec, sessionId, 'git bundle create /tmp/maipai-fork.bundle "$1" ${2:+"^$2"} >/dev/null 2>&1 && base64 < /tmp/maipai-fork.bundle | tr -d "\\n"; rm -f /tmp/maipai-fork.bundle', [REF(sessionId, t.ref), src.git?.head ?? ""]);
    if (r.exit !== 0 || !r.out) throw new CodingSessionError("busy", "Home could not copy that restore point, so it did not make a new session. Try again.");
    bundle = r.out;
  }
  const created = createCodingSession(person, { title: `Branch of ${session.title}`.slice(0, 120), repo: session.repo, environment_id: session.environmentId, ...(session.worker ? { worker: session.worker } : {}), mode: "ask" } as never);
  try {
    await bound.start({ sessionId: created.id, environmentId: session.environmentId });
    const dest = "/tmp/maipai-fork.b64";
    await run(bound.exec!, created.id, 'rm -f "$1"', [dest]);
    for (let at = 0; at < bundle.length; at += CHUNK) {
      const r = await run(bound.exec!, created.id, 'printf %s "$2" >> "$1"', [dest, bundle.slice(at, at + CHUNK)]);
      if (r.exit !== 0) throw new Error("chunk");
    }
    if (bundle) {
      const f = await run(bound.exec!, created.id, 'base64 -d < "$1" > /tmp/maipai-fork.bundle && git fetch -q /tmp/maipai-fork.bundle "$2:$2"; C=$?; rm -f "$1" /tmp/maipai-fork.bundle; exit $C', [dest, REF(sessionId, t.ref!)]);
      if (f.exit !== 0) throw new Error("fetch");
    }
    const r = await run(bound.exec!, created.id, RESTORE, [t.tree, "-"]);
    if (r.exit !== 0 || r.out !== "RESTORED") throw new Error("apply");
  } catch (e) {
    appendLogLine(`coding checkpoint_fork_failed reason=${(e as Error).message === "chunk" || (e as Error).message === "fetch" || (e as Error).message === "apply" ? (e as Error).message : "error"}`);
    await bound?.discard?.(person, created.id).catch(() => undefined); // no orphan: the half-made session and its sandbox go
    throw new CodingSessionError("busy", "Home could not put that state in a new session, so it made none. Try again.");
  }
  appendLogLine(`coding checkpoint_forked`);
  return created;
}
