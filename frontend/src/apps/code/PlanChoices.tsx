// When a plan is ready the person picks what happens next. Approving changes the session's level through the same route the mode picker uses
// (accepting edits still takes its second yes), then the agent is told to go ahead; keeping on planning changes nothing.
import { i18n } from "@lingui/core";
import { useState } from "react";
import { QuestionFlow } from "@maipai/ui/src/elements/question-flow";
import type { CodeMessage, CodeSession } from "./codeApi";

export type PlanChoice = "ask" | "auto_edit" | "keep";
/** The words the agent gets when the person approves a plan in Plans only. */
export const PLAN_GO_AHEAD = "Go ahead with the plan.";
/** What the hub writes when Claude Code asked to leave its plan mode in Plans only (backend lib/codingBridge.ts PLAN_ONLY_LINE). */
const LEAVE_REFUSED = "Plans only: Home did not let the program leave plan mode.";
const LIST_LINE = /^\s*(?:\d+[.)]|[-*])\s+\S/;

/**
 * The message whose finished plan waits on the person, if any. No worker but Claude Code says a plan is ready, so a reply counts when it
 * carries a plan list (the todo tool or two list lines) or Claude Code's refused leave; an ordinary answer in Plans only does not.
 */
export function readyPlanId(session: Pick<CodeSession, "mode" | "state">, messages: readonly CodeMessage[], busy: boolean): string | undefined {
  // The hub settles a finished turn to "idle"; "done" is the spec's word for the same rest.
  if (session.mode !== "plan" || busy || (session.state !== "idle" && session.state !== "done")) return undefined;
  const last = [...messages].reverse().find((m) => m.role !== "system");
  if (!last || last.role === "user") return undefined;
  if (last.parts.some((p) => p.type === "stopped")) return undefined;
  const text = last.parts.map((p) => (p.type === "text" ? p.text : "")).join("\n");
  const planned = last.parts.some((p) => p.type === "plan" || (p.type === "notice" && p.text === LEAVE_REFUSED)) || text.split("\n").filter((line) => LIST_LINE.test(line)).length >= 2;
  return planned && text.trim() ? last.id : undefined;
}

/** The three choices. `onPick` answers false when nothing happened (the person kept asking at the second yes), so the card opens again. */
export function PlanChoices({ id, onPick }: { id: string; onPick: (choice: PlanChoice) => Promise<boolean> }) {
  const [tries, setTries] = useState(0);
  return <>
    <QuestionFlow key={tries} tone="attention" width="fill" data-plan-choices="" data-waiting="true"
      steps={[{ id, question: i18n._({ id: "The plan is ready. What next?", message: "The plan is ready. What next?" }), options: [
        { id: "ask", label: i18n._({ id: "Approve, and ask before each edit", message: "Approve, and ask before each edit" }) },
        { id: "auto_edit", label: i18n._({ id: "Approve, and accept edits", message: "Approve, and accept edits" }) },
        { id: "keep", label: i18n._({ id: "Keep planning", message: "Keep planning" }) },
      ] }]}
      onComplete={async (answers) => { const picked = answers[id]?.[0] as PlanChoice | undefined; if (picked && !(await onPick(picked))) setTries((n) => n + 1); }}
    />
  </>;
}
