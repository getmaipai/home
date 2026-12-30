// PREP-29: the commands and file writes under one task of a coding session's plan, from the transcript the hub already
// keeps. The label is worded here from the tool event; no model writes it. The coding supplier will register this.
import { WorkStatusStep } from "@maipai/spec/gen/ts/work-status-step.js";
import { getCodingSession } from "@/lib/codingSessions";
import { listCodingMessages } from "@/lib/codingTranscript";
import { clipLine } from "@/lib/workStatus/clip";
import { isGuestRole } from "@/lib/audience";
import type { PersonRow } from "@/types";

/** The task id that asks for the steps no task was running for. */
export const OTHER_WORK = "other";

export function codingSteps(person: PersonRow, sessionId: string, taskId: string): WorkStatusStep[] | null {
  if (isGuestRole(person.role)) return null;
  const session = getCodingSession(person, sessionId);
  if (!session) return null;
  const known = new Set(session.plan?.items.map((item) => item.id));
  return listCodingMessages(person.id, sessionId).flatMap((message) => message.parts.flatMap((part, index) => {
    if (part.type !== "tool") return [];
    const under = part.task_id && known.has(part.task_id) ? part.task_id : OTHER_WORK;
    if (under !== taskId) return [];
    return [WorkStatusStep.parse({
      id: `${message.id}:${index}`,
      label: clipLine(part.tool === "command" ? `Ran ${part.summary}` : part.tool === "file_write" ? `Wrote ${part.summary}` : `Read ${part.summary}`, 200),
      state: part.status, exit: part.exit_code ?? null, duration_ms: null, tail: part.output?.slice(-20_000) ?? null, full: part.output_ref ? { kind: "coding-output", id: part.output_ref } : null,
    })];
  }));
}
