// OPS-09: the engine readiness check, plus one tiny structured-output proof and a plain-words note on who holds an
// engine port. The engine process itself is the Stack's; Home sees it through the Stack's readiness check.
import { completeViaStackRequest } from "@/lib/llm";
import { runStackReadinessCheck } from "@/lib/stackUpdates";
import { classifyPortHolder, listenerPids, portHolderNote, recordedEnginePorts } from "@/lib/sidecars";
import { ENGINE_READY_BUDGET_MS } from "@/lib/timeouts";
import { setStructuredProof, structuredProof } from "@/lib/engineStructuredState";
import type { StackCheckRun } from "@/lib/stack/types";
import type { StackOpResult } from "@/lib/stackUpdates";

export type ProofAsk = (timeoutMs: number) => Promise<{ ok: true; text: string } | { ok: false; error: string }>;
export type StructuredState = "ready" | "not_structured" | "unproven";

export interface ReadinessReport {
  ok: true;
  run: StackCheckRun;
  structured: StructuredState;
  structuredReason: string | null;
  portNotes: string[];
}

export function createReadinessBudget(totalMs: number, now: () => number = Date.now) {
  const startedAt = now();
  return { totalMs, remainingMs: () => Math.max(0, totalMs - (now() - startedAt)) };
}

const PROOF_SCHEMA = {
  name: "ready_proof",
  strict: true,
  schema: { type: "object", properties: { ok: { type: "string" } }, required: ["ok"], additionalProperties: false },
};
// The proof needs at least this much of the budget left to be worth sending.
const MIN_PROOF_MS = 1_000;
// A proof request that gets no answer (a timeout or a dropped connection) is not proof the engine cannot do structured
// output, so it only switches it off after this many failed requests in a row on the same engine start.
const REQUEST_FAILURES_TO_SWITCH_OFF = 2;
let requestFailures = { start: "", count: 0 };
export function __resetProofFailuresForTests(): void { requestFailures = { start: "", count: 0 }; }

/** A reason in plain words, or null when the text is valid JSON matching the proof schema. */
function replyProblem(text: string): string | null {
  let value: unknown;
  try { value = JSON.parse(text); } catch { return "The AI engine answered a structured request with text that is not valid JSON."; }
  if (typeof value !== "object" || value === null || Array.isArray(value)) return "The AI engine answered a structured request with JSON of the wrong shape.";
  const keys = Object.keys(value);
  if (typeof (value as Record<string, unknown>).ok !== "string" || keys.length !== 1) return "The AI engine answered a structured request with JSON that does not match the schema.";
  return null;
}

const askStack: ProofAsk = async (timeoutMs) => {
  const result = await completeViaStackRequest("background", {
    model: "judge",
    messages: [{ role: "user", content: "Return the JSON object with ok set to yes." }],
    max_tokens: 16, // exact-ceiling: one-field structured-output proof.
    temperature: 0,
    response_format: { type: "json_schema", json_schema: PROOF_SCHEMA },
  }, undefined, { exactCeiling: true, timeoutMs });
  if (!result.ok) return { ok: false, error: result.failure.error };
  const content = (result.data as { choices?: Array<{ message?: { content?: string } }> }).choices?.[0]?.message?.content;
  return typeof content === "string" ? { ok: true, text: content } : { ok: false, error: "the engine answered without a message" };
};

export interface ReadinessDeps {
  check?: (signal: AbortSignal | undefined, budgetMs: number) => Promise<StackOpResult<StackCheckRun>>;
  ask?: ProofAsk;
  listeners?: (port: number) => number[];
  now?: () => number;
}

/** Runs the Stack readiness check and, when it passes, proves structured output once per engine start. Both draw on
 * ENGINE_READY_BUDGET_MS in total. */
export async function runReadinessWithProof(deps: ReadinessDeps = {}): Promise<ReadinessReport | Extract<StackOpResult<StackCheckRun>, { ok: false }>> {
  const now = deps.now ?? Date.now;
  const budget = createReadinessBudget(ENGINE_READY_BUDGET_MS, now);
  const check = deps.check ?? ((signal) => runStackReadinessCheck(signal));
  const result = await check(AbortSignal.timeout(ENGINE_READY_BUDGET_MS), budget.totalMs);
  if (!result.ok) return result;
  const run = result.value;

  let structured: StructuredState = "unproven";
  let structuredReason: string | null = null;
  if (run.ok) {
    const start = String(run.generation);
    const cached = structuredProof();
    if (cached && cached.start === start) {
      structured = cached.structured ? "ready" : "not_structured";
      structuredReason = cached.reason;
    } else if (budget.remainingMs() < MIN_PROOF_MS) {
      structuredReason = "The structured-output proof ran out of time; it will run on the next check.";
    } else {
      const reply = await (deps.ask ?? askStack)(budget.remainingMs()).catch((e) => ({ ok: false as const, error: (e as Error).message }));
      if (reply.ok) {
        requestFailures = { start, count: 0 };
        const problem = replyProblem(reply.text);
        structured = problem === null ? "ready" : "not_structured";
        structuredReason = problem;
        setStructuredProof({ start, structured: problem === null, reason: problem });
      } else {
        const count = (requestFailures.start === start ? requestFailures.count : 0) + 1;
        requestFailures = { start, count };
        const reason = `The AI engine did not answer a structured request (${reply.error}).`;
        structuredReason = reason;
        if (count >= REQUEST_FAILURES_TO_SWITCH_OFF) {
          structured = "not_structured";
          setStructuredProof({ start, structured: false, reason });
        } // else: stay unproven and uncached so the next check asks again.
      }
    }
  }

  const listeners = deps.listeners ?? listenerPids;
  const portNotes: string[] = [];
  for (const port of recordedEnginePorts()) {
    const note = portHolderNote(port, classifyPortHolder(port, listeners(port)));
    if (note) portNotes.push(note);
  }
  return { ok: true, run, structured, structuredReason, portNotes };
}
