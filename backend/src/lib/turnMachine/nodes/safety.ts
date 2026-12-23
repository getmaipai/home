// U2b, the `safety` node (turn-machine-state-record-2026-09-22.md's
// state table): "the safety check, unchanged" - calls the existing
// safety.ts and memoryContentPolicy.ts floors exactly as the old path
// does, wrapped in the node contract. This is the one node this repo's
// safety architecture (docs/SAFETY.md) says must never become a
// judgment: it stays a direct call to the deterministic floor, not a
// reimplementation of it.
import { checkSafety } from "@maipai/spec/safety/ts/classifier.js";
import type { evaluateSafety } from "@/lib/safety";
import { carriesCrisisSignal } from "@/lib/safety";
import { checkRequest } from "@/lib/filter/door";
import { detectCredential } from "@/lib/memoryContentPolicy";
import { childQuietTime } from "@/lib/childRest";
import { turnAgeBand } from "../speaker";
import { notifyOncePerTurn, conversationInCrisis } from "@/lib/turnShared";
import type { Node, TurnState, NodeOutcome } from "../contract";

export interface SafetyInput {
  utterance: string;
}

export interface SafetyOutput {
  safety: ReturnType<typeof evaluateSafety>;
  crisis: boolean;
  credentialBlock: boolean;
  /** HOME-05: this child's or teen's quiet time is on and the turn carries no crisis or safety flag: it gets the fixed line, no model call. */
  quiet?: { opensAt: number };
}

export const safetyNode: Node<SafetyInput, SafetyOutput> = async (state, input) => {
  // THIN-0N: the speaker's effective band, as the turn machine.
  const band = turnAgeBand(state.surface, state.actor, state.speakerEvidence, new Date(), state.deviceId);
  // CONTENT-POLICY-02: the request goes through the filter door; its `minor-line` rater runs the same evaluateSafety(text, band, "message")
  // and the verdict carries that result, so the crisis, notify and credential handling below read what they always did.
  const verdict = await checkRequest({
    surface: "reply", audience: { actor: state.actor, band },
    request: { kind: "text", text: input.utterance, field: "transcript", point: "request", surface: "reply" },
  });
  const found = verdict.safety;
  // A held verdict with no result (the floor threw) is a refusal; the caller's own after-failure path reads the classifier directly.
  if (!found) throw new Error("the filter door returned no safety result");
  const safety: ReturnType<typeof evaluateSafety> = verdict.verdict === "held" && found.action !== "refuse" ? { ...found, flagged: true, action: "refuse" } : found;
  // SAFETY-NOTIFY-NEXT-01: the identical input-side call the old engine file's
  // own the turn machine makes (CHAT-02: "the input side shares the per-turn
  // dedupe with the output side") - fired regardless of `action`
  // (allow_with_resources and refuse can both flag a minor's turn), and
  // before a refusal is even decided, exactly as the old path does.
  notifyOncePerTurn(state.actor, safety, state.turnId, "[turn]");
  // THIN-0L (SAFETY-01, the old path's `inCrisis`): this turn's own
  // self-harm signal, or one on any of the conversation's last
  // CRISIS_STATE_TURNS turns (a temporary session included). The state
  // keeps the overlay on every reply and stops packages and lookups.
  const crisis = carriesCrisisSignal(safety) || conversationInCrisis(state.conversationId);
  const credential = detectCredential(input.utterance);
  // HOME-05: quiet time never stands in the way of crisis or safety handling: only a turn the floor allowed with no flag and no crisis state is held.
  const rest = !crisis && !credential.detected && !safety.flagged && safety.action === "allow" ? childQuietTime(state.actor) : undefined;
  const outcome: NodeOutcome = { ok: true };
  return {
    outcome,
    output: { safety, crisis, credentialBlock: credential.detected, ...(rest?.active ? { quiet: { opensAt: rest.opensAt } } : {}) },
  };
};

/** The state table's own routing for this node's result: `refused` for
 * a refuse action, `blocked` for a credential line, else `commands`. */
export function safetyRoute(output: SafetyOutput): "refused" | "blocked" | "commands" {
  if (output.safety.action === "refuse") return "refused";
  if (output.credentialBlock || output.quiet) return "blocked";
  return "commands";
}

/** THIN-0M: when this node itself throws, the turn is refused with no
 * result to read. The spec's classifier is called directly (not through
 * the failing evaluateSafety()) so an input that stated self-harm still
 * gets the crisis resources, which cannot be configured off, and the
 * logged turn still marks the conversation (THIN-0L). Returns the
 * classifier's result as a refusal, or undefined when a second failure
 * leaves nothing to read: the refusal stands, never a thrown error. */
export function inputSafetyAfterFailure(utterance: string): ReturnType<typeof evaluateSafety> | undefined {
  try {
    const result = checkSafety(utterance, { isMinor: true });
    return { ...result, action: "refuse" };
  } catch {
    return undefined;
  }
}

export function applySafety(state: TurnState, output: SafetyOutput): void {
  state.safety = output.safety;
  state.crisis = output.crisis;
  if (output.quiet) state.quietTime = output.quiet;
}
