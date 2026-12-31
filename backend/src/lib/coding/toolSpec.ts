// The `code` tool's description, kept apart from its runner so the tool registry can read it without joining the import loop.
import type { ToolSpec } from "@/lib/llm";

export const CODE_TOOL_ID = "code";
export const CODE_ACTIONS = ["places", "start", "status", "read", "send", "stop", "measure", "fix", "verify", "note"] as const;
export type CodeAction = (typeof CODE_ACTIONS)[number];

/** PREP-42: the person's composer pick for the local coder, from their own turn request. Never a tool argument: the model cannot set either value. */
export interface CodePick { tier?: "standard" | "boost" | "max"; mode: "plan" | "ask" | "auto_edit" }
/** What a start card states, kept with the parked ask so the tap starts exactly that. */
export type CodeStart = Required<CodePick>;

export const CODE_ARGS_SCHEMA = {
  type: "object",
  required: ["action"],
  properties: {
    action: { type: "string", enum: [...CODE_ACTIONS] },
    session_id: { type: "string", description: "The session, for status, read, send and stop." },
    task: { type: "string", maxLength: 4000, description: "What the coding agent should do (start), or the person's next instruction (send)." },
    place: { type: "string", description: "A place id from `places` (start). Leave out for this hub." },
    folder: { type: "string", maxLength: 100, description: "A folder name a computer offers (start on a computer)." },
    mode: { type: "string", enum: ["plan", "ask"], description: "plan only reads and plans; ask asks before each change (start)." },
    agent: { type: "string", enum: ["local", "codex", "claude-code"], description: "Which coding agent does the work (start). Leave out for the local coder; use codex or claude-code only when the person names it." },
    text: { type: "string", maxLength: 4000, description: "Ledger item text." },
    evidence: { type: "string", maxLength: 2000, description: "Evidence for a verify entry." },
    fixes: { type: "array", items: { type: "integer", minimum: 1 }, description: "Fix entry numbers this verify checks." },
  },
  additionalProperties: false,
};
export function codeToolSpec(attached = false): ToolSpec {
  const actions = attached ? CODE_ACTIONS.filter((action) => action !== "places") : CODE_ACTIONS;
  const schema = attached ? { type: "object", required: ["action"], properties: {
    action: { type: "string", enum: [...actions] },
    session_id: { type: "string", description: "Ignored in this attached workspace chat; actions use the attached session." },
    task: CODE_ARGS_SCHEMA.properties.task,
    mode: CODE_ARGS_SCHEMA.properties.mode,
  }, additionalProperties: false } : CODE_ARGS_SCHEMA;
  return {
    id: CODE_TOOL_ID,
    description: "Work in this chat's attached coding workspace. start: request starting work (the person confirms on a card). status: session status. read: the agent's last reply and plan. send: pass the person's next instruction. stop: stop the session. You cannot approve, answer or apply: those are buttons the person presses.",
    args: schema,
  };
}
