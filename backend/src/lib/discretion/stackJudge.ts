import { completeBackground } from "@/lib/llm";
import type { JudgeDeps } from "./judge";

/** The Stack role the discretion judge uses. The live accuracy run (docs/reports/discretion-judge-accuracy.md) compares roles. */
export const DISCRETION_JUDGE_MODEL = "chat";

/** The production judge call: the household's own Stack, local, structured JSON back, never an outside service. */
export function stackJudgeCall(model: string = DISCRETION_JUDGE_MODEL): JudgeDeps["call"] {
  return async (messages) => {
    const r = await completeBackground(messages.map((m) => ({ role: m.role, content: m.content })), { temperature: 0, thinking: false, dropReasoning: true, model });
    if (!r.ok) throw new Error(`the judge is unavailable (${r.failureKind ?? "unknown"})`);
    const m = /\{[\s\S]*\}/.exec(r.text);
    return m ? m[0] : r.text;
  };
}
