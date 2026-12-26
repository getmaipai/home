// The pure half of the transcript move: turns built from stored messages, no db and no I/O, so an import can run it twice and get the same keys.
// It imports nothing, so scripts (the dev seed) can use it without pulling the backend into their typecheck. The message and part types are the loose
// shape it reads; the stored `CodingMessageWire` and `CodingPart` of lib/codingTranscript.ts fit them.
interface CodingPart { type: string; [key: string]: unknown }
interface CodingMessageWire { seq: number; role: "user" | "agent" | "system"; parts: CodingPart[]; created_at: string }

/** One turn of the page: what the person asked, what the agent said back, and when the turn started. */
export interface TranscriptTurnDraft { key: string; userText: string; replyText: string; createdAt: string }

const join = (lines: string[]): string => lines.filter((line) => line.length > 0).join("\n\n");

const partLines = (part: CodingPart): string[] => {
  switch (part.type) {
    case "text":
    case "notice":
      return [String(part.text)];
    case "plan":
      return (part.items as { text: string; done: boolean }[]).map((item) => `${item.done ? "[x]" : "[ ]"} ${item.text}`);
    case "tool": {
      const label = part.status === "failed" ? "Failed" : part.status === "running" ? "Running" : "Ran";
      return [`${label}: ${String(part.summary)}`];
    }
    case "approval":
      return [`Asked to ${String(part.effect)}: ${String(part.status)}`];
    case "stopped":
      return [`Stopped: ${String(part.reason)}`];
    default:
      return [];
  }
};

const userLines = (message: CodingMessageWire): string[] => message.parts.flatMap((part) => (part.type === "text" ? [String(part.text)] : []));

/** Groups a session's messages into turns: a user message opens a turn and takes the agent messages after it until the next user message. System messages are dropped. */
export function mapTranscriptToTurns(sessionId: string, messages: readonly CodingMessageWire[]): TranscriptTurnDraft[] {
  const drafts: { first: CodingMessageWire; userText: string[]; replyText: string[] }[] = [];
  for (const message of messages) {
    if (message.role === "system") continue;
    if (message.role === "user" || drafts.length === 0) {
      drafts.push({ first: message, userText: message.role === "user" ? userLines(message) : [], replyText: message.role === "agent" ? message.parts.flatMap(partLines) : [] });
      continue;
    }
    const current = drafts[drafts.length - 1]!;
    if (message.role === "agent") current.replyText.push(...message.parts.flatMap(partLines));
  }
  return drafts
    .map((draft) => ({ key: `coding:${sessionId}:${draft.first.seq}`, userText: join(draft.userText), replyText: join(draft.replyText), createdAt: draft.first.created_at }))
    .filter((turn) => turn.userText.length > 0 || turn.replyText.length > 0);
}