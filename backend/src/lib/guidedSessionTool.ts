// HOME-07: the `guided_step` assistant tool. It is offered only while the person's chat has a running guided session (lib/guidedSessionStore.ts),
// so a chat with no session never sees it. `current` hands the model the step it must stay on; `advance` is a request, not a move: the step
// changes only when this turn's answer is stored, so the answer has to tell the person (no silent advance). Read-only for the policy runner.
import { listComingUp } from "@/lib/comingUpList";
import type { ToolSpec } from "@/lib/llm";
import type { ContextItem } from "@/lib/turnMachine/contract";
import type { PersonRow } from "@/types";
import { outcomeOf, type ToolExecutionOutcome } from "@/lib/turnContext";
import { getCurrentGuided, moveGuidedByTool, requestGuidedAdvance, type GuidedView } from "@/lib/guidedSessionStore";

export const GUIDED_STEP_TOOL_ID = "guided_step";
export const GUIDED_ACTIONS = ["current", "advance", "back", "restart"] as const;

export function guidedStepToolSpec(): ToolSpec {
  return {
    id: GUIDED_STEP_TOOL_ID,
    description: "A guided session is running in this chat. Use action current to read the step the person is on and keep to it. Use action advance only when the person says they are done with the step: it asks to move on, and your answer must tell them which step they finished and what comes next. Use action back when the person wants the step before, and action restart when they want to start over from step 1; say where they are now. The step only changes through this tool, never because of the words alone.",
    args: { type: "object", required: ["action"], properties: { action: { type: "string", enum: [...GUIDED_ACTIONS] } }, additionalProperties: false },
  };
}

function reject(callId: string, line: string, failureKind: "found_nothing" | "bad_arguments"): ToolExecutionOutcome {
  return outcomeOf({ callId, packageId: GUIDED_STEP_TOOL_ID, status: failureKind === "bad_arguments" ? "rejected" : "failed", via: "tool_call", args: {}, durationMs: 0, errorCode: "guided_step", failureKind, userMessage: line } as Parameters<typeof outcomeOf>[0]);
}
function ok(callId: string, action: string, text: string, session: GuidedView): ToolExecutionOutcome {
  return outcomeOf({ callId, packageId: GUIDED_STEP_TOOL_ID, status: "succeeded", via: "tool_call", args: { action }, durationMs: 0, result: { reply: { text }, data: { session_id: session.id, step: session.current_step, total: session.total_steps }, actions: [] } });
}
export const stepLine = (s: GuidedView, n: number): string => `Step ${n} of ${s.total_steps}: ${s.steps[n - 1]?.title ?? ""}\n${s.steps[n - 1]?.text ?? ""}${s.steps[n - 1]?.check ? `\nBefore moving on: ${s.steps[n - 1]!.check}` : ""}`;

export async function runGuidedStepTool({ actor, conversationId, turnId, args, callId }: { actor: Pick<PersonRow, "id">; conversationId: string | undefined; turnId: string; args: Record<string, unknown>; callId: string }): Promise<ToolExecutionOutcome> {
  const action = args.action;
  if (action !== "current" && action !== "advance" && action !== "back" && action !== "restart") return reject(callId, "Use action current, advance, back or restart.", "bad_arguments");
  const session = conversationId ? getCurrentGuided(actor.id, conversationId, turnId) : null;
  if (!session || session.state !== "running") return reject(callId, "There is no guided session running in this chat.", "found_nothing");
  if (action === "current") {
    return ok(callId, action, `${session.title}. ${stepLine(session, session.current_step)}\nKeep to this step. Do not teach later steps and do not move on until the person says they are done.`, session);
  }
  if (action === "back" || action === "restart") {
    const moved = moveGuidedByTool(actor.id, conversationId!, action, turnId);
    if (!moved.ok) return reject(callId, moved.error, moved.status === 409 ? "bad_arguments" : "found_nothing");
    const now = moved.value;
    return ok(callId, action, `${action === "back" ? "Went back one step." : "Started over."} In your answer, tell the person they are now on step ${now.current_step} of ${now.total_steps}.\n${stepLine(now, now.current_step)}\nKeep to this step.`, now);
  }
  const requested = requestGuidedAdvance(actor.id, conversationId!, turnId);
  if (!requested) return reject(callId, "There is no guided session running in this chat.", "found_nothing");
  const last = session.current_step >= session.total_steps;
  const confirm = last
    ? `Advance requested: this was the last step. In your answer, confirm that "${session.title}" is finished. If your answer does not say so, the session stays on this step.`
    : `Advance requested. In your answer, confirm that step ${session.current_step} is done and tell the person step ${session.current_step + 1} of ${session.total_steps} is next. If your answer does not say so, the session stays on this step.\nNext:\n${stepLine(session, session.current_step + 1)}\nGive only that next step.`;
  return ok(callId, action, confirm, requested);
}

/** The one context line for a turn in a chat with a running session: the step, its prompt and its check. Null when none runs. */
export function guidedStepContextItem(personId: string, conversationId: string | undefined): ContextItem | null {
  if (!conversationId) return null;
  const session = getCurrentGuided(personId, conversationId);
  if (!session || session.state !== "running") return null;
  const text = `Guided session "${session.title}" is running in this chat. The person is on step ${session.current_step} of ${session.total_steps}.\n${stepLine(session, session.current_step)}\nKeep to this step. The step changes only when you call guided_step (advance when they are done, back, restart); the words next, back or start over alone do not move it. Tell the person when it moves.`;
  // Cooking and the like: a wait on a timer is time for the next step. Offering it moves nothing; only guided_step does.
  const waiting = session.current_step < session.total_steps && listComingUp({ id: personId } as PersonRow).some((row) => row.kind === "timer" && Date.parse(row.at) > Date.now());
  const meanwhile = waiting ? `\nA timer is running. This overrides "do not teach later steps" for one step only: offer the person the next step to do while they wait, and do not call advance until they are done with this one.\n${stepLine(session, session.current_step + 1)}` : "";
  return { id: "guided-step", text: text + meanwhile, source: "package", subjects: [], disclosure: "child_ok" };
}
