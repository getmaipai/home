// PRIVACY-LEVEL-PROOF-01: the one answer to "may this class of data be saved for this chat". A persistence point calls mayRetain() with
// the chat's temporary flag and the speaker's band; it never decides from the flag alone. A minor never gets zero retention: the safety
// trail (tool audit rows and the refusal record) stays in a minor's temporary chat. Who may start a temporary chat is access.ts's
// canHaveTemporaryChat(); this file only decides what is kept once one exists.
export type RetentionClass = "memory" | "transcript" | "attachment" | "tool_audit" | "safety_trail";
export interface RetentionContext { temporary: boolean; band: "child" | "teen" | "adult" }

export function mayRetain(cls: RetentionClass, ctx: RetentionContext): boolean {
  if (!ctx.temporary) return true;
  // The safety trail is the one class a temporary chat keeps, and only for a minor. A tool audit row carries only a tool name and an
  // action word (rule 6a), so for a minor it is that trail; for an adult it is dropped like everything else.
  if (cls === "safety_trail" || cls === "tool_audit") return ctx.band !== "adult";
  return false;
}

export interface RetentionPoint {
  id: string;
  class: RetentionClass;
  /** The file that decides, by calling mayRetain, whether this class is saved for the chat. */
  guard: string;
  /** Every file under backend/src that inserts into a table of this class. A file not listed here fails the test. */
  writers: readonly string[];
}

export const RETENTION_POINTS: readonly RetentionPoint[] = [
  { id: "transcript", class: "transcript", guard: "lib/turnMachine/turnNext.ts", writers: ["lib/conversationHistory.ts", "lib/legacyImport.ts", "routes/devUi.ts"] },
  { id: "memory", class: "memory", guard: "lib/gate/decide.ts", writers: ["lib/memoryIngestion.ts", "lib/learning/evidenceWriter.ts"] },
  // A background lookup of something a person mentioned (RULES I23), sealed and private to them.
  { id: "mention_finding", class: "memory", guard: "lib/learning/mentionLookup.ts", writers: ["lib/learning/mentionLookup.ts"] },
  { id: "attachment", class: "attachment", guard: "lib/turnMachine/turnNext.ts", writers: ["lib/attachments.ts", "lib/media/fetchedFiles.ts"] },
  { id: "tool_audit", class: "tool_audit", guard: "lib/toolAudit.ts", writers: ["lib/toolAudit.ts"] },
  // Code transcript copy and move: a Code session is an owner-initiated coding conversation of an admitted ADULT (workspace chats are created
  // only for adults, and the importer refuses any non-adult owner and any temporary conversation), so no minor band or temporary chat can
  // reach these writers. The move's audit row is the admin's counts-only record, never message content.
  { id: "code_transcript", class: "transcript", guard: "lib/codingTranscriptImport.ts", writers: ["lib/codingTranscriptImport.ts", "lib/codingTurnRows.ts"] },
  // Pictures and files attached to a Code message wait on disk for a queued message, Retry or Resume; saved only through mayRetain("attachment"), removed with the session purge and the person.
  { id: "code_command_output", class: "transcript", guard: "lib/codingOutputStore.ts", writers: [] },
  { id: "code_plan", class: "transcript", guard: "lib/codingGoal.ts", writers: [] },
  { id: "code_attachment", class: "attachment", guard: "lib/codingAttachmentStore.ts", writers: [] },
  { id: "code_transcript_audit", class: "tool_audit", guard: "lib/codingTranscriptMove.ts", writers: ["lib/codingTranscriptMove.ts"] },
  // A worker's own helper (helper_start, helper_end) kept as one summary row on the Code session (P2-T8). Same reach as the Code transcript: an admitted adult's own session, never a temporary chat.
  { id: "code_helper_summary", class: "transcript", guard: "lib/codingChildLinks.ts", writers: ["lib/codingChildLinks.ts"] },
  // The outside-agent audit trail: who sent how many bytes to which provider and when. Counts only, never content (rule 6a). Written only for an admitted adult.
  { id: "code_outside_send", class: "tool_audit", guard: "lib/codingOutsideAudit.ts", writers: ["lib/codingOutsideAudit.ts"] },
];

/** The tables that hold chat-derived data. A new writer of any of these must be added to RETENTION_POINTS. */
export const RETENTION_TABLES = ["conversationTurns", "memoryRecords", "attachments", "toolAudit", "codingOutsideSends"] as const;
// Episodes, their embeddings and the rolling summary are derived only from stored turns, so a chat whose transcript is not kept has none
// to derive from; the transcript guard covers them.
