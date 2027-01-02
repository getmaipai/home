// CODE-AGENT-01: a Code session's transcript, stored like a conversation's message list in part form. Every part is credential-redacted on the way in
// (lib/codingRedact.ts); what is stored is what the page shows, so a leaked token is never recoverable from disk.
import type { ApprovalChange } from "@/lib/codingApprovalChange";
import { and, asc, desc, eq, gt, inArray, lt, sql } from "drizzle-orm";
import { db, sqlite } from "@/db";
import { codingMessages } from "@/db/schema";
import { bumpTranscriptGeneration } from "@/lib/codingTranscriptGeneration";
import { newCodingMessageId } from "@/lib/id";
import { nextHlc } from "@/lib/hlc";
import { redactDeep } from "@/lib/codingRedact";
import { notifyCodingChange } from "@/lib/codingStream";
import { writeThroughCodingMessage } from "@/lib/codingTurnPartsWriteThrough";
import { appendPartsFirst, nextCodingSeq, partsFirstOn, replacePartsFirst } from "@/lib/codingPartsFirst";

/** Who wrote a part when it was not the coding agent. Only a companion so far. */
export type CodingPartAuthor = { kind: "companion"; id: string };

/** The part shapes the agent bridge writes. `tool` covers a command or a file change; `approval` is a held host request; `stopped` is the stopped-run card. */
export type CodingPart =
  /** `author` marks a line that is not the coding agent's: a companion's side answer (its own message between agent messages). Absent means the agent. */
  | { type: "text"; text: string; author?: CodingPartAuthor }
  /** A picture a companion shared into the thread. `src` is a site path of an existing asset; `action` names the button the screen may offer under it. */
  | { type: "image"; src: string; alt: string; author?: CodingPartAuthor; action?: "add_to_project" }
  /** The agent's own thinking, shown folded above its reply. Never sent back to an agent, and not part of the reply's text. */
  | { type: "reasoning"; text: string }
  | { type: "plan"; items: { text: string; done: boolean }[] }
  | { type: "tool"; tool: "command" | "file_write" | "read" | "fetch"; status: "running" | "done" | "failed"; summary: string; exit_code?: number; output?: string; /** PREP-29: the plan item running when it started. */ task_id?: string; /** PREP-31: the kept full output, present only when `output` was cut. */ output_ref?: string; output_bytes?: number }
  | { type: "search"; pattern: string; matches: number }
  | { type: "subagent"; task: string; ok: boolean; steps: number }
  /** W2-G: `detail` names the exact command, path or host behind the ask (redacted on the way in like every other string). */
  | { type: "approval"; request_id: string; effect: string; status: "pending" | "allowed" | "denied" | "dismissed"; detail?: string; session_scope?: boolean; change?: ApprovalChange; instead?: string; plan_approval?: boolean; where?: { computer: string; level: "look" | "folders" | "machine"; folder: string }; /** This card starts an outside helper of that kind. */ start_helper?: "claude-code" | "codex" | "claude-api" }
  /** W2-A: one numbered question from the agent (the ask_person tool). `answered` holds the person's words once they answer. AV3: `suggested` is the 1-based number of the option the agent would pick, when it named one. */
  | { type: "question"; request_id: string; question: string; options: string[]; answered?: string; suggested?: number }
  /** W2-I: a look the agent asked for while it kept working (the request_review tool). `done` is set when the owner marks it reviewed. */
  | { type: "review"; request_id: string; summary: string; done?: boolean }
  /** AV7: the note the agent saved for this project. `saved` carries the whole stored text; `waiting` means the run had read outside content, so the save waits for the person's click. */
  | { type: "project_note"; text: string; request_id: string; state: "saved" | "waiting" }
  /** G11: a picture or file the person sent with a message. `sent_to` names the outside provider that received it, or null when it stayed on this home. */
  | { type: "attachment"; kind: "image" | "file"; name: string; mime?: string; bytes?: number; path?: string; sent_to: string | null }
  | { type: "stopped"; reason: "user" | "wall_clock" | "error" | "denied"; code?: string }
  /** Engine-reported token numbers for one turn (a system message; the app never draws it). The context ring reads the latest. */
  | { type: "usage"; input: number; output: number; /** R6: seconds the local coder ran this turn (idle time between turns is not counted). */ seconds?: number }
  | { type: "notice"; text: string }
  | { type: "compaction"; label: "Thread compacted"; text: string; keep_from_seq: number; /** CODE-REWIND-02: this seed replaces the worker's own history (a rewind, an Undo, a fork), so the local coder starts a fresh one from it. */ restart?: true }
  /** CODE-REWIND-01: the marker a rewind leaves (a system message that also holds a `compaction` part, so the worker is told only the kept thread). Turns from `from_seq` to `to_seq` stay in the thread, shown as rewound. `undo_of` is set on the marker that undoes an earlier one. No text of the person's is kept here. */
  | { type: "rewind"; from_seq: number; to_seq: number; checkpoint_id: string | null; safety_checkpoint_id: string | null; undo_of?: string }
  /** The files a finished turn changed, read inside the sandbox after the turn (W1-E). `total` is every file the count saw; `files` holds at most the first 20. */
  | { type: "changes"; files: { path: string; additions: number; deletions: number }[]; total: number }
  /** CODE-PR-05 (a Home coding vocabulary part, not spec): what the person's git host reports for the pull request's head commit, written by Home, never by the agent. `status` is where the card is
   *  (`waiting` for Fix it and Not now, `fixing` once Fix it ran, `dismissed`, `info` for a pass or "no checks", `stopped` when Home stopped watching and says why in `message`). `kit_status` and `word`
   *  are the kit Status kind and the word shown beside it, for the whole card and for each check. */
  | { type: "checks"; request_id: string; pull_request: number; head: string; state: "none" | "pending" | "passing" | "failing" | "unknown"; status: "waiting" | "fixing" | "fixed" | "ready" | "dismissed" | "superseded" | "info" | "stopped";
      kit_status: "online" | "offline" | "maintenance" | "degraded"; word: string; message?: string; /** `push`: the card offers the existing confirmed push (never a push of its own). */ action?: "push"; /** The seq of the fix turn's own message: only parts after it count as that turn's result. */ fix_after_seq?: number; /** How many files the session showed changed when Fix it ran: a restart that lost the turn's own `changes` part still tells a fix from no fix. */ fix_files_before?: number;
      items: { name: string; state: "pending" | "passing" | "failing" | "skipped" | "unknown"; kit_status: "online" | "offline" | "maintenance" | "degraded"; word: string; link?: string;
        detail?: { title: string; summary: string; annotations: { path: string; line: number; level: string; title: string; message: string }[] } }[] };
export interface CodingMessageWire { id: string; session_id: string; seq: number; role: "user" | "agent" | "system"; parts: CodingPart[]; created_at: string }

const MAX_PARTS_TEXT = 200_000;

function inWriteTransaction<T>(fn: () => T): T {
  const run = sqlite.transaction(fn);
  return sqlite.inTransaction ? run() : run.immediate();
}

export function appendCodingMessage(input: { sessionId: string; personId: string; role: CodingMessageWire["role"]; parts: CodingPart[] }): { id: string; seq: number; redacted: number } {
  const clean = redactDeep(input.parts.map((p) => ((p.type === "text" || p.type === "reasoning") && p.text.length > MAX_PARTS_TEXT ? { ...p, text: p.text.slice(0, MAX_PARTS_TEXT) } : p)));
  const id = newCodingMessageId();
  // CODE-08 step C: with coding.write_parts_first ON both tables are written in one transaction, copy first. A message that cannot be placed falls through to the old order below.
  if (partsFirstOn()) {
    const stored = appendPartsFirst({ sessionId: input.sessionId, personId: input.personId, role: input.role, parts: clean.value, id });
    if (stored) { notifyCodingChange(input.sessionId, id); return { id, seq: stored.seq, redacted: clean.found }; }
  }
  // The seq is taken and used inside one BEGIN IMMEDIATE transaction (the write lock is held from the MAX(seq) read to the insert), so two processes on one hub.db can never read the same top.
  // Inside an outer transaction (a savepoint) the outer one already holds that lock. A failed insert rolls back and rethrows the same error; the seq is only a number read, nothing is consumed.
  const seq = inWriteTransaction(() => {
    const next = nextCodingSeq(input.sessionId);
    bumpTranscriptGeneration();
    db.insert(codingMessages).values({ id, sessionId: input.sessionId, personId: input.personId, seq: next, role: input.role, parts: clean.value as unknown as Record<string, unknown>[], createdAt: new Date().toISOString(), hlc: nextHlc() }).run();
    return next;
  });
  writeThroughCodingMessage(id);
  notifyCodingChange(input.sessionId, id);
  return { id, seq, redacted: clean.found };
}

/** Replaces one message's parts (a streaming reply grows, a pending approval resolves). Redacted again. */
export function replaceCodingMessageParts(personId: string, messageId: string, parts: CodingPart[]): void {
  const clean = redactDeep(parts);
  const row = db.select({ sessionId: codingMessages.sessionId }).from(codingMessages).where(and(eq(codingMessages.id, messageId), eq(codingMessages.personId, personId))).get();
  if (row && partsFirstOn() && replacePartsFirst(personId, messageId, row.sessionId, clean.value)) { notifyCodingChange(row.sessionId, messageId); return; }
  bumpTranscriptGeneration();
  db.update(codingMessages).set({ parts: clean.value as unknown as Record<string, unknown>[], hlc: nextHlc() }).where(and(eq(codingMessages.id, messageId), eq(codingMessages.personId, personId))).run();
  if (row) { writeThroughCodingMessage(messageId); notifyCodingChange(row.sessionId, messageId); }
}

export const toWire = (r: typeof codingMessages.$inferSelect): CodingMessageWire => ({ id: r.id, session_id: r.sessionId, seq: r.seq, role: r.role, parts: r.parts as unknown as CodingPart[], created_at: r.createdAt });

export function listCodingMessages(personId: string, sessionId: string): CodingMessageWire[] {
  return db.select().from(codingMessages).where(and(eq(codingMessages.sessionId, sessionId), eq(codingMessages.personId, personId))).orderBy(asc(codingMessages.seq)).all().map(toWire);
}

/** W2-E: only the messages newer than `after` (seq greater than it), oldest first. The poll cursor: an empty tail is an empty list. */
export function listCodingMessagesAfter(personId: string, sessionId: string, after: number): CodingMessageWire[] {
  return db.select().from(codingMessages).where(and(eq(codingMessages.sessionId, sessionId), eq(codingMessages.personId, personId), gt(codingMessages.seq, after))).orderBy(asc(codingMessages.seq)).all().map(toWire);
}

/** Track 5: just these messages (by id) of one session, oldest first; an id from another session or person is not returned. */
export function listCodingMessagesByIds(personId: string, sessionId: string, ids: string[]): CodingMessageWire[] {
  if (!ids.length) return [];
  return db.select().from(codingMessages).where(and(eq(codingMessages.sessionId, sessionId), eq(codingMessages.personId, personId), inArray(codingMessages.id, ids))).orderBy(asc(codingMessages.seq)).all().map(toWire);
}

/** W2-E: one page of at most `limit` messages older than `before` (seq less than it), returned oldest first. `has_earlier` is true while a message sits below the window, so the reader knows whether another page is worth asking for. With no `before`, the newest window of the whole transcript. */
export function pageCodingMessages(personId: string, sessionId: string, before: number | undefined, limit: number): { messages: CodingMessageWire[]; has_earlier: boolean } {
  const scope = and(eq(codingMessages.sessionId, sessionId), eq(codingMessages.personId, personId));
  const rows = db.select().from(codingMessages).where(before === undefined ? scope : and(scope, lt(codingMessages.seq, before))).orderBy(desc(codingMessages.seq)).limit(limit).all();
  const messages = [...rows].reverse().map(toWire);
  const hasEarlier = messages.length > 0 && db.select({ seq: codingMessages.seq }).from(codingMessages).where(and(scope, lt(codingMessages.seq, messages[0]!.seq))).limit(1).get() !== undefined;
  return { messages, has_earlier: hasEarlier };
}

/** CODE-FIX-01: the reason code of the session's last stop when it was an error and nothing came after it (the agent's stopped part is the newest message), else null. */
export function lastErrorStopCode(personId: string, sessionId: string): { code: string; at: string } | null {
  const row = db.select().from(codingMessages).where(and(eq(codingMessages.sessionId, sessionId), eq(codingMessages.personId, personId))).orderBy(desc(codingMessages.seq)).limit(1).get();
  return errorStopOfNewest(row ? { role: row.role, parts: row.parts as unknown as CodingPart[], createdAt: row.createdAt } : undefined);
}
/** The one extraction both readers use for the failure line (the old one here, the copy reader in codingReadFromParts.ts): the newest message decides. */
export const errorStopOfNewest = (m: { role: string; parts: CodingPart[]; createdAt: string } | undefined): { code: string; at: string } | null => {
  if (!m || m.role !== "agent") return null;
  const stop = m.parts.find((p) => p.type === "stopped" && p.reason === "error");
  return stop && stop.type === "stopped" ? { code: stop.code ?? "error", at: m.createdAt } : null;
};
export const errorStopOf = (messages: CodingMessageWire[]): { code: string; at: string } | null => {
  const m = messages.at(-1);
  return errorStopOfNewest(m ? { role: m.role, parts: m.parts, createdAt: m.created_at } : undefined);
};

/** W2-A: every question part of a session, oldest first, with the message that holds it. */
export type QuestionPartRow = { messageId: string; parts: CodingPart[]; part: Extract<CodingPart, { type: "question" }> };
export type ReviewPartRow = { messageId: string; parts: CodingPart[]; part: Extract<CodingPart, { type: "review" }> };
/** The one extraction both readers use (the old one here, the copy reader in codingReadFromParts.ts), so the list, its order and its fields cannot differ. */
export const questionPartsOf = (messages: CodingMessageWire[]): QuestionPartRow[] =>
  messages.flatMap((m) => m.parts.map((part) => ({ messageId: m.id, parts: m.parts, part }))).filter((row) => row.part.type === "question") as QuestionPartRow[];
export const reviewPartsOf = (messages: CodingMessageWire[]): ReviewPartRow[] =>
  messages.flatMap((m) => m.parts.map((part) => ({ messageId: m.id, parts: m.parts, part }))).filter((row) => row.part.type === "review") as ReviewPartRow[];
export function listQuestionParts(personId: string, sessionId: string): QuestionPartRow[] {
  return questionPartsOf(listCodingMessages(personId, sessionId));
}

/** W2-A: true while the session has a question nobody has answered (the session reads needs_you until then). */
export function hasUnansweredQuestion(personId: string, sessionId: string): boolean {
  return listQuestionParts(personId, sessionId).some((row) => row.part.answered === undefined);
}

/** W2-I: every review part of a session, oldest first, with the message that holds it. */
export function listReviewParts(personId: string, sessionId: string): ReviewPartRow[] {
  return reviewPartsOf(listCodingMessages(personId, sessionId));
}

/** W2-I: how many reviews of this session the owner has not marked reviewed yet (the list counts them and its Needs you filter reads them). */
export function countWaitingReviews(personId: string, sessionId: string): number {
  return waitingReviewsOf(listCodingMessages(personId, sessionId));
}
/** The one count both the per-session reader above and the batched list use. */
export const waitingReviewsOf = (messages: CodingMessageWire[]): number => reviewPartsOf(messages).filter((row) => row.part.done !== true).length;

/** CODE-09 (C28): the open reviews of many sessions at once, in ONE grouped statement, without loading a transcript into memory: SQLite walks each message's parts and
 *  counts the review parts not marked done (the same rule as `waitingReviewsOf`: `done !== true`). A session with none is absent from the map. The `LIKE` keeps messages
 *  without a review out of the walk. Ids go in chunks of 10 000 (the statement count grows only past that, never per session). */
export function waitingReviewCounts(personId: string, sessionIds: readonly string[]): Map<string, number> {
  const counts = new Map<string, number>();
  const ids = [...new Set(sessionIds)];
  for (let i = 0; i < ids.length; i += 10_000) {
    const chunk = ids.slice(i, i + 10_000);
    const marks = chunk.map(() => "?").join(",");
    const found = sqlite.query(`SELECT m.session_id AS id, COUNT(*) AS n FROM coding_messages m, json_each(m.parts) p
      WHERE m.person_id = ? AND m.session_id IN (${marks}) AND m.parts LIKE '%"review"%' AND json_extract(p.value, '$.type') = 'review' AND json_extract(p.value, '$.done') IS NOT 1
      GROUP BY m.session_id`).all(personId, ...chunk) as Array<{ id: string; n: number }>;
    for (const row of found) counts.set(row.id, row.n);
  }
  return counts;
}

/** CODE-FIX-01: the text of the person's newest message, for Retry. Null when there is none. */
export function lastUserText(personId: string, sessionId: string): string | null {
  const rows = db.select().from(codingMessages).where(and(eq(codingMessages.sessionId, sessionId), eq(codingMessages.personId, personId), eq(codingMessages.role, "user"))).orderBy(desc(codingMessages.seq)).limit(1).all();
  return firstTextOf(rows[0]?.parts as unknown as CodingPart[] | undefined);
}
/** The one extraction both readers use for Retry: the first text part of the newest user message, byte for byte. */
export const firstTextOf = (parts: CodingPart[] | undefined): string | null => {
  const part = parts?.find((p) => p.type === "text");
  return part && part.type === "text" ? part.text : null;
};
export const userTextOf = (messages: CodingMessageWire[]): string | null => firstTextOf(messages.findLast((m) => m.role === "user")?.parts);

// CODE-REWIND-04: the one rule for which turns a rewind hides. A marker (a system message with a `rewind` part) hides seq `from_seq` up to its own seq, unless an
// Undo marker (`undo_of`) cancels it. The worker's thread, chat search, the export and the rewind routes all read this.
type RewindPart = Extract<CodingPart, { type: "rewind" }>;
export const rewindOf = (m: { parts: CodingPart[] }): RewindPart | undefined => m.parts.find((p): p is RewindPart => p.type === "rewind");
/** Markers that still hide a range: not themselves undo markers and not undone by a later one. */
export function activeRewindMarkers(messages: readonly CodingMessageWire[]): { message: CodingMessageWire; part: RewindPart }[] {
  const undone = new Set(messages.map((m) => rewindOf(m)?.undo_of).filter((x): x is string => typeof x === "string"));
  return messages.flatMap((m) => { const part = rewindOf(m); return part && part.undo_of === undefined && !undone.has(m.id) ? [{ message: m, part }] : []; });
}
export type RewoundRange = { from: number; to: number };
export const rewoundRangesOf = (messages: readonly CodingMessageWire[]): RewoundRange[] => activeRewindMarkers(messages).map((k) => ({ from: k.part.from_seq, to: k.message.seq }));
export const isRewound = (ranges: readonly RewoundRange[], seq: number): boolean => ranges.some((r) => seq >= r.from && seq < r.to);
/** The thread the worker still stands on: everything except messages inside an active rewound range and the markers themselves. */
export function liveCodingMessages(messages: readonly CodingMessageWire[]): CodingMessageWire[] {
  const ranges = rewoundRangesOf(messages);
  return messages.filter((m) => !rewindOf(m) && !isRewound(ranges, m.seq));
}
/** The ranges a session's active rewinds hide, read from the marker rows alone (no transcript load), for callers that scan many sessions. */
export function rewoundRangesForSession(personId: string, sessionId: string): RewoundRange[] {
  const rows = sqlite.query(`SELECT id, session_id, seq, role, parts, created_at FROM coding_messages WHERE session_id = ? AND person_id = ? AND parts LIKE '%"type":"rewind"%'`).all(sessionId, personId) as { id: string; session_id: string; seq: number; role: CodingMessageWire["role"]; parts: string; created_at: string }[];
  return rewoundRangesOf(rows.map((r) => ({ id: r.id, session_id: r.session_id, seq: r.seq, role: r.role, parts: JSON.parse(r.parts) as CodingPart[], created_at: r.created_at })));
}
/** CODE-REWIND-02: the local coder keeps its own history and resumes it (`--continue`). A rewind, an Undo and a fork each seed the thread anew with a `restart` compaction part,
 *  so the worker's history starts over from the newest one: `epoch` names which history to use (0 = the original) and `sinceSeq` is where it begins. */
export function workerHistoryOf(messages: readonly CodingMessageWire[]): { epoch: number; sinceSeq: number } {
  const seeds = messages.filter((m) => m.parts.some((p) => p.type === "compaction" && p.restart === true));
  return { epoch: seeds.length, sinceSeq: seeds.at(-1)?.seq ?? 0 };
}
