// The hub's side of restore points for a session on a paired computer. The git work happens on the computer (helper/src/history.ts), in its sandbox; the
// hub keeps the two trees each turn went from and to, and asks for the change list or the undo by them.
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { codingSessions } from "@/db/schema";
import { channelOf, computerOfEnvironment, type Channel } from "@/lib/codingComputers";
import { accessFor } from "@/lib/computerAccess";
import { CodingSessionError, MAX_CHECKPOINTS, updateSession } from "@/lib/codingSessions";
import { appendCodingMessage } from "@/lib/codingTranscript";
import { readCodingTranscriptForTurn } from "@/lib/codingTurnTranscript";
import { summarizeTestOutput } from "@/lib/codingTestStamp";
import { redactCredentials } from "@/lib/codingRedact";
import { newCodingCheckpointId } from "@/lib/id";
import { nextHlc } from "@/lib/hlc";
import { appendLogLine } from "@/lib/log";
import { AGENT_COMMAND_TIMEOUT_SECONDS } from "@/lib/codingAgentDefaults";
import type { FolderAnswer, FolderAsk, Turn } from "../../../helper/src/history";
import { inGitRecords, SEARCH_RESULT_CAP, TREE_ENTRY_CAP, type Listing, type TreeEntry } from "@/lib/codingFolderBrowse";
import { classDir, dataDir, repoRoot } from "@/lib/paths";

/** The helper answers folder asks from this protocol on. */
export const HISTORY_PROTOCOL = 3;
/** And read-only looks (list, search, read) from this one. An older helper is never sent them: it would not know the word. */
export const BROWSE_PROTOCOL = 4;
export const historyWait = { ms: 60_000, testMs: (AGENT_COMMAND_TIMEOUT_SECONDS + 30) * 1000 };
const pending = new Map<string, { computerId: string; done: (answer: FolderAnswer) => void }>();
/** Folder asks still waiting on a computer. */
export const historyAsksOpen = (): number => pending.size;
/** A `folder_result` frame: taken only from the computer that was asked. */
export function folderResult(computerId: string, frame: Record<string, unknown>): void {
  const held = typeof frame.id === "string" ? pending.get(frame.id) : undefined;
  if (held?.computerId === computerId) held.done(frame as unknown as FolderAnswer);
}

/** Where Home is installed and keeps its data, as this hub knows them. */
export const hubFolders = (): string[] => [...new Set([repoRoot, dataDir, classDir("backups"), classDir("received-backups")])];

const rowOf = (sessionId: string) => db.select().from(codingSessions).where(eq(codingSessions.id, sessionId)).get();
function reach(sessionId: string): { channel: Channel; folder: string; level: string; approval: string; hubData: boolean; hubHost: boolean } | null {
  const row = rowOf(sessionId);
  const computer = row && computerOfEnvironment(row.environmentId);
  const access = computer && !computer.revokedAt ? accessFor(row.personId, computer) : null;
  const folder = row?.computerFolder ?? "";
  const channel = computer && access ? channelOf(computer.id) : null;
  return channel && access && channel.protocol >= HISTORY_PROTOCOL && folder && access.folders.includes(folder) && channel.folders.includes(folder) ? { channel, folder, level: access.level, approval: access.approval, hubData: access.hubData, hubHost: computer!.hubHost } : null;
}

/** `signal` ends the wait (and sends nothing once aborted). */
async function ask(sessionId: string, request: Omit<FolderAsk, "session_id"> & { hub_data?: boolean; protected?: string[] }, signal?: AbortSignal): Promise<FolderAnswer | null> {
  const at = reach(sessionId);
  if (!at || signal?.aborted) return null;
  const id = newCodingCheckpointId();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stop: (() => void) | undefined;
  try {
    return await new Promise<FolderAnswer | null>((resolve) => {
      pending.set(id, { computerId: at.channel.computerId, done: resolve });
      stop = () => resolve(null);
      signal?.addEventListener("abort", stop, { once: true });
      timer = setTimeout(() => resolve(null), request.op === "test" ? historyWait.testMs : historyWait.ms);
      timer.unref?.();
      at.channel.send({ t: "folder", id, session_id: sessionId, folder: at.folder, level: at.level, ...request });
    });
  } finally { clearTimeout(timer); pending.delete(id); if (stop) signal?.removeEventListener("abort", stop); }
}

type Entry = NonNullable<NonNullable<ReturnType<typeof rowOf>>["checkpoints"]>[number];
const isTurn = (c: Entry): c is Entry & { git: { before: string; tree: string } } => !!c.git?.before;
const turnsOf = (entries: Entry[]): Turn[] => entries.filter(isTurn).map((c) => ({ before: c.git.before, after: c.git.tree }));

function save(sessionId: string, label: string, turnId: string, before: string, after: string, files: number): void {
  const row = rowOf(sessionId);
  if (!row) return;
  const messageId = [...readCodingTranscriptForTurn(row.personId, sessionId)].reverse().find((m) => m.role === "user")?.id ?? null;
  const entry: Entry = { id: newCodingCheckpointId(), at: new Date().toISOString(), label, files, git: { tree: after, before, head: null, message_id: messageId, turn_id: turnId, previous_id: null } };
  db.update(codingSessions).set({ checkpoints: [...(row.checkpoints ?? []), entry].slice(-MAX_CHECKPOINTS), updatedAt: new Date().toISOString(), hlc: nextHlc() }).where(eq(codingSessions.id, sessionId)).run();
}

/** The state before a turn; null when there is nothing to take it with (offline, an older helper, look only, no repository). */
export const beforeTurn = async (sessionId: string, signal: AbortSignal): Promise<string | null> => (await ask(sessionId, { op: "snapshot" }, signal))?.tree ?? null;

/** After a turn: the restore point, the Changes count and card, and the project's test result. Never fails the turn.
 * The test is a command on the person's computer that nobody was asked about, so it runs only for a turn that ended cleanly (`clean`: not stopped, nothing
 * refused) under a grant that lets commands run without asking. Otherwise the session reports no test result, not an older one. */
export async function afterTurn(sessionId: string, turnId: string, before: string | null, clean: boolean, signal: AbortSignal): Promise<void> {
  try {
    if (!before) return;
    const after = (await ask(sessionId, { op: "snapshot" }))?.tree;
    if (!after || after === before) return;
    const step = await ask(sessionId, { op: "plan", turns: [{ before, after }] });
    if (!step?.changes?.length) return;
    save(sessionId, "Before your message", turnId, before, after, step.changes.length);
    const row = rowOf(sessionId);
    if (!row) return;
    const all = await ask(sessionId, { op: "plan", turns: turnsOf(row.checkpoints ?? []) });
    if (all?.changes) {
      showCounts(sessionId, all.changes);
      appendCodingMessage({ sessionId, personId: row.personId, role: "agent", parts: [{ type: "changes", files: all.changes.slice(0, 20).map(({ path, additions, deletions }) => ({ path, additions, deletions })), total: all.changes.length }] });
    }
    const tested = clean && reach(sessionId)?.approval === "no_ask" ? (await ask(sessionId, { op: "test" }, signal))?.test : undefined;
    if (!tested) updateSession(sessionId, { tests: null });
    else {
      const counts = tested.output.split("\n").map((l) => l.trim()).filter((l) => /\d+\s*(pass|passed|fail|failed)/i.test(l));
      updateSession(sessionId, { tests: { exit: tested.exit, command: tested.command, summary: redactCredentials(summarizeTestOutput(counts.length ? counts.join(" | ") : tested.output)).text } });
    }
  } catch { appendLogLine("coding computer_history_failed"); }
}

function showCounts(sessionId: string, changes: NonNullable<FolderAnswer["changes"]>): void {
  updateSession(sessionId, { changes: { files: changes.length, additions: changes.reduce((n, f) => n + f.additions, 0), deletions: changes.reduce((n, f) => n + f.deletions, 0) } });
}

export async function computerChanges(sessionId: string): Promise<{ available: boolean; files: NonNullable<FolderAnswer["changes"]>; diff: string; truncated: boolean }> {
  const turns = turnsOf(rowOf(sessionId)?.checkpoints ?? []);
  const got = turns.length ? await ask(sessionId, { op: "plan", turns }) : null;
  return got?.changes ? { available: true, files: got.changes, diff: redactCredentials(got.diff ?? "").text, truncated: got.truncated === true } : { available: false, files: [], diff: "", truncated: false };
}

/** The turns an undo of this point takes back: it and every later one. */
function from(sessionId: string, checkpointId: string): Turn[] {
  const list = rowOf(sessionId)?.checkpoints ?? [];
  const at = list.findIndex((c) => c.id === checkpointId && isTurn(c));
  if (at < 0) throw new CodingSessionError("not_found", "That restore point was not found. Pick one from the list.");
  return turnsOf(list.slice(at));
}
const UNREACHABLE = "Home could not reach the folder on your computer, so nothing was changed. Check its MaiPai helper is running and up to date, then try again.";

export async function computerPreview(sessionId: string, checkpointId: string): Promise<{ files: string[]; count: number }> {
  const got = await ask(sessionId, { op: "plan", turns: from(sessionId, checkpointId) });
  if (!got?.restore) throw new CodingSessionError("busy", UNREACHABLE);
  return { files: got.restore.slice(0, 200), count: got.restore.length };
}

/** The caller holds the session. The state before the undo is saved first, and is its own restore point (undoing it brings the work back). */
export async function computerUndo(sessionId: string, checkpointId: string): Promise<void> {
  const turns = from(sessionId, checkpointId);
  const before = (await ask(sessionId, { op: "snapshot" }))?.tree;
  if (!before) throw new CodingSessionError("busy", UNREACHABLE);
  const done = await ask(sessionId, { op: "restore", turns });
  const after = (await ask(sessionId, { op: "snapshot" }))?.tree;
  if (after && after !== before) save(sessionId, "Before going back", "restore", before, after, done?.restore?.length ?? 0);
  if (!done?.restore) throw new CodingSessionError("busy", "Going back did not finish. Check the folder on your computer, then try again.");
  const all = await ask(sessionId, { op: "plan", turns: turnsOf(rowOf(sessionId)?.checkpoints ?? []) });
  if (all?.changes) {
    // A file put back to where it started is no longer a change.
    showCounts(sessionId, all.changes);
  }
}

// ---- Looking at the folder (read only) --------------------------------------------------------------------------------------------------------
// The person's own session, their live grant for its folder, and a helper that knows the ask: all read at every look. The computer fences the paths
// (lib/codingFolderBrowse.ts there); the hub fences them again before asking and trusts no shape of the answer.
const OFFLINE = "Home could not reach the folder on your computer. Check its MaiPai helper is running and you still have access to that folder, then try again.";
const OLD_HELPER = "The MaiPai helper on that computer is too old to show its files here. Update it, then try again.";
const BAD_PATH = "That path leaves the session's folder, so Home did not read it. Use a path inside the folder.";

async function look(sessionId: string, request: Pick<FolderAsk, "op" | "path" | "query" | "cap">): Promise<FolderAnswer> {
  const at = reach(sessionId);
  if (!at) throw new CodingSessionError("busy", OFFLINE);
  if (at.channel.protocol < BROWSE_PROTOCOL) throw new CodingSessionError("busy", OLD_HELPER);
  // On the hub's own computer, a folder holding Home's data is not shown unless the grant says the person may reach it.
  const guard = at.hubHost && !at.hubData ? { protected: hubFolders() } : {};
  const got = await ask(sessionId, { ...request, ...guard, hub_data: at.hubData });
  if (!got) throw new CodingSessionError("busy", OFFLINE);
  if (!got.ok) throw new CodingSessionError("bad_input", typeof got.error === "string" ? got.error.slice(0, 300) : OFFLINE);
  return got;
}

const insideAnswer = (p: unknown): p is string => typeof p === "string" && p.length > 0 && p.length <= 4096 && !p.startsWith("/") && !p.split(/[\\/]/).includes("..") && !inGitRecords(p);
function listing(got: FolderAnswer, cap: number): Listing {
  const entries: TreeEntry[] = (Array.isArray(got.entries) ? got.entries : []).filter((e) => e && insideAnswer(e.path) && (e.kind === "file" || e.kind === "folder"))
    .slice(0, cap).map((e) => ({ path: e.path, name: e.path.slice(e.path.lastIndexOf("/") + 1), depth: e.path.split("/").length - 1, kind: e.kind }));
  return { entries, truncated: got.truncated === true };
}

export const computerTree = async (sessionId: string): Promise<Listing> => listing(await look(sessionId, { op: "list" }), TREE_ENTRY_CAP);
export const computerSearch = async (sessionId: string, query: string): Promise<Listing> => listing(await look(sessionId, { op: "search", query: query.slice(0, 200) }), SEARCH_RESULT_CAP);

export async function computerRead(sessionId: string, path: string, cap: number): Promise<{ bytes: Buffer; resolved: string }> {
  if (!insideAnswer(path) || path.includes("\0")) throw new CodingSessionError("bad_input", inGitRecords(path) ? "That file is part of git's own records, so Home does not open it here. Pick a file from the list." : BAD_PATH);
  const got = await look(sessionId, { op: "read", path, cap });
  const bytes = Buffer.from(typeof got.data === "string" ? got.data : "", "base64");
  if (bytes.length > cap || !insideAnswer(got.resolved)) throw new CodingSessionError("bad_input", "That file is too large to open here. Choose a smaller file.");
  return { bytes, resolved: got.resolved };
}
