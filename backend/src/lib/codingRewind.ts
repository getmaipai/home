// CODE-REWIND-01 (docs/design/code-rewind-fork-2026-12-26.md): rewind to a person's own message, undo that, preview it, and fork a new chat from it. The FILES come from the
// turn-end restore points of lib/codingCheckpoints.ts (one implementation, every worker); this module owns the gates, the thread marker and its undo, the plain-words
// refusals, and a fork that starts in Ask with nothing copied. Only the person's own tap reaches these functions, through routes that check `confirm`; no tool, worker or
// model call does (rules 1 and 6). Nothing is ever deleted from the thread: a rewind adds one system message holding a `rewind` part (the range now shown as rewound) and a
// `compaction` part (so the worker is told only the kept thread, through lib/codingTurnTranscript.ts `compactionContextOf` as shipped).
// Rule 6a: no log line and no audit detail holds a message's words, a title or a path.
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { codingEvents, codingMessages } from "@/db/schema";
import { checkpointBefore, checkpointFor, forkFromCheckpoint, isRestoring, listCheckpoints, previewRestore, RESTORE_RUNNING_LINE, restoreCheckpoint } from "@/lib/codingCheckpoints";
import { codingTranscriptReadable, codingTranscriptReader } from "@/lib/codingTranscriptAccess";
import { audienceBand } from "@/lib/audience";
import { recordCodingEvent } from "@/lib/codingEvents";
import { CodingSessionError, createCodingSession, getSessionRow, requireCodingAccess, type CodingSessionWire } from "@/lib/codingSessions";
import { activeTurnOf, deleteCodingSession } from "@/lib/codingTurns";
import { appendCodingMessage, firstTextOf, listCodingMessages, replaceCodingMessageParts, type CodingMessageWire, type CodingPart } from "@/lib/codingTranscript";
import { nextCodingSeq } from "@/lib/codingPartsFirst";
import { appendLogLine } from "@/lib/log";
import type { PersonRow } from "@/types";

const CONFIRM_FIRST = "Confirm first: this changes your files or starts a new chat. Tap the confirm button, then try again.";
const COMPUTER_SESSION = "Rewind and fork are not available for a session on your own computer. Open the folder there and use its own history.";
const NO_POINT = "There is no restore point for that message yet, so its files cannot be put back. Wait for the agent to finish, or pick another message.";
const CAP = 40_000;

type RewindPart = Extract<CodingPart, { type: "rewind" }>;
/** What puts the files where they were before a message: a restore point and which side of it, or nothing (no turn ever changed a file around it). */
const NOT_FOUND = "That session was not found. It may have been deleted.";
type Plan = { files: true; id: string; to: "after" | "before" } | { files: false };

const rewindOf = (m: CodingMessageWire): RewindPart | undefined => m.parts.find((p): p is RewindPart => p.type === "rewind");

/** Marker messages that still hide a range: not themselves undo markers and not undone by a later one. */
function activeMarkers(messages: readonly CodingMessageWire[]): { message: CodingMessageWire; part: RewindPart }[] {
  const undone = new Set(messages.map((m) => rewindOf(m)?.undo_of).filter((x): x is string => typeof x === "string"));
  return messages.flatMap((m) => { const part = rewindOf(m); return part && part.undo_of === undefined && !undone.has(m.id) ? [{ message: m, part }] : []; });
}
/** The thread the worker still stands on: everything except messages inside an active rewound range and the markers themselves. */
function liveMessages(messages: readonly CodingMessageWire[]): CodingMessageWire[] {
  const hidden = activeMarkers(messages).map((k) => ({ from: k.part.from_seq, to: k.message.seq }));
  return messages.filter((m) => !rewindOf(m) && !hidden.some((h) => m.seq >= h.from && m.seq < h.to));
}
const lineOf = (m: CodingMessageWire): string => m.parts.map((p) => p.type === "text" ? p.text : p.type === "tool" ? `[${p.tool}: ${p.summary}]` : "").filter(Boolean).join(" ");
/** What the worker is told for a kept thread: any earlier genuine compaction summary, then each kept message as one line (the format `compactCodingSession` and `compactionContextOf` use). The oldest content is trimmed past 40,000 characters. */
function threadText(kept: readonly CodingMessageWire[]): string {
  const summary = kept.findLast((m) => m.parts.some((p) => p.type === "compaction"))?.parts.find((p) => p.type === "compaction");
  const lines = kept.filter((m) => m.role !== "system" && lineOf(m)).map((m) => `${m.role}: ${lineOf(m)}`);
  const text = [summary && summary.type === "compaction" ? summary.text : "", lines.join("\n\n")].filter(Boolean).join("\n\n");
  const note = "[Oldest content trimmed.]\n\n";
  return text.length > CAP ? `${note}${text.slice(-(CAP - note.length))}` : text;
}

/** Appends the marker message. The compaction part's `keep_from_seq` is the marker's own seq, so the kept range after it is empty and the text is all the worker is told. */
function appendMarker(person: PersonRow, sessionId: string, rewind: RewindPart, kept: readonly CodingMessageWire[]): { id: string; seq: number } {
  const text = threadText(kept);
  const parts = (keep: number): CodingPart[] => [rewind, { type: "compaction", label: "Thread compacted", text, keep_from_seq: keep }];
  const expected = nextCodingSeq(sessionId);
  const out = appendCodingMessage({ sessionId, personId: person.id, role: "system", parts: parts(expected) });
  if (out.seq !== expected) replaceCodingMessageParts(person.id, out.id, parts(out.seq)); // another write took the number first: point at the real one
  return { id: out.id, seq: out.seq };
}

interface Found { session: NonNullable<ReturnType<typeof getSessionRow>>; messages: CodingMessageWire[] }

/** The one gate: Code admits the person, the session is theirs (an unknown and a foreign id read the same), no turn runs and no restore runs. `confirm` is checked for the changing calls only. */
function open(person: PersonRow, sessionId: string, confirm: boolean | null): Found {
  // Jesse's ruling: an adult, or a teen with an admin's Code grant on their own local-coder session. Anyone else reads as an unknown id; an adult Code does not admit keeps the household's copy.
  if (codingTranscriptReader(person) === null) {
    if (person.role !== "guest" && audienceBand(person) === "adult") requireCodingAccess(person);
    throw new CodingSessionError("not_found", NOT_FOUND);
  }
  if (confirm === false) throw new CodingSessionError("bad_input", CONFIRM_FIRST);
  const session = getSessionRow(person.id, sessionId);
  if (!session || !codingTranscriptReadable(person, { id: session.id, personId: session.personId })) throw new CodingSessionError("not_found", NOT_FOUND);
  if (isRestoring(sessionId)) throw new CodingSessionError("busy", RESTORE_RUNNING_LINE);
  if (activeTurnOf(sessionId)) throw new CodingSessionError("busy", "This chat is still working. Stop it first, then try again.");
  return { session, messages: listCodingMessages(person.id, sessionId) };
}

/** The person's message and what puts the files back to before it. A message whose turn changed files uses its own restore point (`before`); a quiet one uses `checkpointBefore`.
 *  With no restore point at all, no turn ever changed a file and only the thread moves. */
function target(found: Found, sessionId: string, messageId: string): { message: CodingMessageWire; plan: Plan } {
  const message = found.messages.find((m) => m.id === messageId);
  if (!message) throw new CodingSessionError("not_found", "That message was not found. Pick one of your messages in this chat, then try again.");
  if (message.role !== "user") throw new CodingSessionError("bad_input", "Rewind and fork work on your own message. Pick one you sent, then try again.");
  if (!liveMessages(found.messages).some((m) => m.id === message.id)) throw new CodingSessionError("bad_input", "That message was rewound. Undo the rewind, or pick a message after it, then try again.");
  const found1 = checkpointFor(sessionId, messageId);
  if (found1.reason === "unsupported") throw new CodingSessionError("busy", COMPUTER_SESSION);
  if (found1.checkpoint) return { message, plan: { files: true, id: found1.checkpoint.id, to: "before" } };
  if (found1.reason === "none") throw new CodingSessionError("busy", NO_POINT);
  // unchanged: the turn answering this message left no restore point. The state before it is the nearest point at or before it (after that turn), else the very start (before the first point).
  const prior = checkpointBefore(sessionId, messageId);
  if (prior) return { message, plan: { files: true, id: prior.id, to: "after" } };
  const first = listCheckpoints(sessionId).find((c) => c.kind === "git");
  return { message, plan: first ? { files: true, id: first.id, to: "before" } : { files: false } };
}

export interface RewindResult { marker_id: string; prefill: string; safety_checkpoint_id: string | null }
export interface RewindPreview { files: string[]; count: number; thread_only: boolean }

/** A dry run for the confirm dialog: the files a rewind would change. Touches nothing. */
export async function previewRewind(person: PersonRow, sessionId: string, messageId: string): Promise<RewindPreview> {
  const found = open(person, sessionId, null);
  const { plan } = target(found, sessionId, messageId);
  if (!plan.files) return { files: [], count: 0, thread_only: true };
  const out = await previewRestore(sessionId, plan.id, { to: plan.to });
  return { ...out, thread_only: false };
}

/** Files go back to before the message; the thread keeps every turn and the later ones show as rewound. The state it replaces is saved by the restore itself (pinned), so the rewind can be undone. */
export async function rewindToMessage(person: PersonRow, sessionId: string, messageId: string, opts: { confirm: boolean }): Promise<RewindResult> {
  const found = open(person, sessionId, opts.confirm === true);
  const { message, plan } = target(found, sessionId, messageId);
  let marker = null as { id: string; seq: number } | null;
  const write = async (ids?: { before_restore_id: string }): Promise<void> => {
    const saved = ids?.before_restore_id ?? null;
    const messages = listCodingMessages(person.id, sessionId); // read again now that the session is held
    const kept = liveMessages(messages).filter((m) => m.seq < message.seq);
    marker = appendMarker(person, sessionId, { type: "rewind", from_seq: message.seq, to_seq: messages.at(-1)!.seq, checkpoint_id: plan.files ? plan.id : null, safety_checkpoint_id: saved }, kept);
  };
  // The marker is written while the library still holds the session, so no message slips in between; if it throws, the library puts the files back.
  let before: string | null = null;
  if (plan.files) before = (await restoreCheckpoint(sessionId, plan.id, { to: plan.to, confirm: true, inHold: write })).before_restore_id;
  else {
    await write();
    recordCodingEvent({ sessionId, personId: person.id, kind: "checkpoint_restored", detail: { via: "rewind_thread_only" } });
  }
  appendLogLine("coding rewind_done");
  return { marker_id: marker!.id, prefill: firstTextOf(message.parts) ?? "", safety_checkpoint_id: before };
}

/** Puts the files and the whole kept thread back. Once per rewind, newest first, and only before the person's next message. */
export async function undoRewind(person: PersonRow, sessionId: string, markerId: string, opts: { confirm: boolean }): Promise<{ marker_id: string }> {
  const found = open(person, sessionId, opts.confirm === true);
  const marker = found.messages.find((m) => m.id === markerId && rewindOf(m) && rewindOf(m)!.undo_of === undefined);
  if (!marker) throw new CodingSessionError("not_found", "That rewind was not found. It may already be undone.");
  if (found.messages.some((m) => rewindOf(m)?.undo_of === markerId)) throw new CodingSessionError("bad_input", "That rewind was already undone.");
  if (found.messages.some((m) => m.role === "user" && m.seq > marker.seq)) throw new CodingSessionError("busy", "A rewind can be undone only before your next message. Fork from the earlier message instead.");
  if (activeMarkers(found.messages).at(-1)?.message.id !== markerId) throw new CodingSessionError("busy", "A newer rewind comes first. Undo that one, then this one.");
  const part = rewindOf(marker)!;
  if (part.safety_checkpoint_id && !listCheckpoints(sessionId).some((c) => c.id === part.safety_checkpoint_id)) throw new CodingSessionError("busy", "That rewind can no longer be undone: its saved copy of your files is gone. Fork from the earlier message instead.");
  let out = null as { id: string; seq: number } | null;
  const write = async (): Promise<void> => {
    const messages = listCodingMessages(person.id, sessionId);
    const remaining = activeMarkers(messages).filter((k) => k.message.id !== markerId);
    const kept = messages.filter((m) => !rewindOf(m) && !remaining.some((k) => m.seq >= k.part.from_seq && m.seq < k.message.seq));
    out = appendMarker(person, sessionId, { ...part, undo_of: markerId }, kept);
  };
  if (part.safety_checkpoint_id) await restoreCheckpoint(sessionId, part.safety_checkpoint_id, { confirm: true, inHold: write });
  else await write();
  appendLogLine("coding rewind_undone");
  return { marker_id: out!.id };
}

export interface ForkResult { session_id: string; prefill: string }

/** One message of the thread before the chosen one, as the fork keeps it: nothing that would ask the person again or look like a grant (an open question, any approval, a review). */
function copiedParts(parts: CodingPart[]): CodingPart[] {
  return parts.flatMap((p): CodingPart[] => {
    if (p.type === "usage" || p.type === "compaction" || p.type === "rewind") return [];
    if (p.type === "question") return p.answered === undefined ? [] : [p];
    if (p.type === "approval") return []; // an allowed or held request is never carried into a new chat
    if (p.type === "review") return [{ ...p, done: true }];
    return [p];
  });
}

/** A new chat starts from the files before the message, with the thread before it. The original session, files and messages are not touched. */
export async function forkFromMessage(person: PersonRow, sessionId: string, messageId: string, opts: { confirm: boolean }): Promise<ForkResult> {
  const found = open(person, sessionId, opts.confirm === true);
  const { message, plan } = target(found, sessionId, messageId);
  const { session } = found;
  // The checkpoint library makes the new session in Ask with the default network and no mounts, and moves no approval or grant. When no turn ever changed a file the
  // starting files are the original ones, so a plain new session of the same place is the right start.
  let created: CodingSessionWire;
  if (plan.files) created = await forkFromCheckpoint(person, sessionId, plan.id, { to: plan.to });
  else created = createCodingSession(person, { title: `Branch of ${session.title}`.slice(0, 120), repo: session.repo as never, environment_id: session.environmentId, ...(session.worker ? { worker: session.worker } : {}), mode: "ask" } as never);
  try {
    const before = liveMessages(found.messages).filter((m) => m.seq < message.seq);
    appendCodingMessage({ sessionId: created.id, personId: person.id, role: "system", parts: [{ type: "notice", text: "Forked from an earlier chat." }] });
    for (const m of before) {
      if (m.role === "system") continue;
      const parts = copiedParts(m.parts);
      if (parts.length) appendCodingMessage({ sessionId: created.id, personId: person.id, role: m.role, parts });
    }
    const text = threadText(before);
    const seq = nextCodingSeq(created.id);
    const last = appendCodingMessage({ sessionId: created.id, personId: person.id, role: "system", parts: [{ type: "compaction", label: "Thread compacted", text, keep_from_seq: seq }] });
    if (last.seq !== seq) replaceCodingMessageParts(person.id, last.id, [{ type: "compaction", label: "Thread compacted", text, keep_from_seq: last.seq }]);
    recordCodingEvent({ sessionId: created.id, personId: person.id, kind: "checkpoint_restored", detail: { via: "fork" } }); // inside the try: a throw here leaves no live fork
    appendLogLine("coding fork_done");
  } catch (e) {
    // A throw part way leaves no half-made chat: its messages go, and the session goes to the trash with its sandbox ended.
    db.delete(codingMessages).where(eq(codingMessages.sessionId, created.id)).run();
    db.delete(codingEvents).where(eq(codingEvents.sessionId, created.id)).run();
    await deleteCodingSession(person, created.id).catch(() => false);
    throw e;
  }
  return { session_id: created.id, prefill: firstTextOf(message.parts) ?? "" };
}
