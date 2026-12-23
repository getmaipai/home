import type { PersonRow } from "@/types";
import { decideCapture, runCapture, type CaptureDecision } from "./captureSession";
import { runNotesTool } from "./tools";

/** Shared by the turn machine: the one-line answer for a capture-session turn, or null for an ordinary turn. The save goes through notes_capture. */
export function captureDecisionFor(input: { conversationId: string; actor: PersonRow; band: string; text: string }): CaptureDecision | null {
  return decideCapture(input);
}

export async function runCaptureDecision(input: { decision: CaptureDecision; conversationId: string; actor: PersonRow; text: string; turnId?: string; surface?: string }): Promise<string> {
  return runCapture({
    ...input,
    save: async ({ items, topic }) => {
      try {
        const out = await runNotesTool({ actor: input.actor, tool: "notes_capture", args: { items, ...(topic ? { topic } : {}) }, callId: `capture-session-${input.turnId ?? "turn"}`, turnId: input.turnId, surface: input.surface });
        const text = out.result?.reply?.text ?? "";
        return { ok: text.startsWith("Saved "), text: text || "Nothing was saved." };
      } catch { return { ok: false, text: "Nothing was saved because notes could not be written." }; }
    },
  });
}

export async function handleCaptureTurn(input: { conversationId: string; actor: PersonRow; band: string; text: string; turnId?: string; surface?: string }): Promise<string | null> {
  const decision = decideCapture(input);
  return decision ? runCaptureDecision({ ...input, decision }) : null;
}
