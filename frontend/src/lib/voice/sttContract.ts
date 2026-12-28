// DICT-01 (2026-09-23): this file used to hand-declare its own guessed
// shape for `WS /api/stt/stream`'s server messages ({type, text}),
// written before the real route existed - "the frozen C-to-E contract"
// its own header called it. Once the route landed, the real spec
// (`@maipai/spec/voice/ts/sttTypes.ts`'s `SttWireEvent`, the type
// `backend/src/lib/sttSession.ts` actually sends) turned out to use
// short keys instead ({t, v}), and nobody reconciled the two: dictation
// silently did nothing in every browser, forever, because
// `sttDictationAdapter.ts`'s `switch (message.type)` never matched a
// single real server message (a live Jesse report, "I don't think
// dictation works in the browser yet," diagnosed by a headless Chromium
// repro with a fake mic device - zero audio frames ever left the
// client, because the "ready" message's `t` field was read as `type`
// and never matched, so `startMicCapture()` was never even called).
// Re-exported from the real spec now, not hand-copied a second time -
// the same "one definition" reason every other spec-backed type in this
// codebase already imports rather than mirrors. `SttHelloMessage` is
// gone with it: the spec names no client-to-server "hello" message at
// all (only the audio frames themselves and an optional `{"t":"end"}`),
// so the one `sttSocket.ts` used to send was never part of any real
// contract and the server has never read it.
// STT-SMARTTURN-01: the hub marks the partial it transcribed at the first silent frame with `edge: true` (additive; absent on
// cadence partials and from older hubs), so the client can begin a speculative turn on it before the final lands.
export type SttServerMessage =
  | import("@maipai/spec/voice/ts/sttTypes.js").SttWireEvent
  // A final that answered a coding approval card (spoken approval); additive.
  | { t: "final"; v: string; approval: "allow" | "deny" }
  | { t: "ready" }
  | { t: "no_speech"; heard_sound: true; line?: string }
  | { t: "partial"; v: string; edge: true; end?: { unfinished: boolean } }
  | { t: "timing"; speech_end_to_final_ms: number; silence_wait_ms: number };
export type SttServerMessageWithTiming = SttServerMessage;
import { z } from "zod";

/** STT-SMARTTURN-01: what the speculative start did on a turn, for the voice timing record (counts only). */
/** `armed`: the client could start one and the final came first (no edge partial reached it); `no_conversation`: the voice chat has no
 * conversation id yet (a new chat's first turn); `too_long`: over 40 words; `refused`: the hub said no (400); `request_failed`: the start
 * request itself failed; `started`: begun and unresolved; `confirmed` / `discarded`: the final's verdict; `off`: the setting is off. */
export type SpeculativeOutcome = typeof SPECULATIVE_OUTCOMES[number];
/** `unfinished`: every edge partial read as a mid-sentence fragment, so no run was started; `late_start`: the start request was still in
 * flight when the final came (the hub answered after the silence timer). */
export const SPECULATIVE_REFUSAL_CODES = ["off", "not_spoken", "surface", "age", "pending_ask", "active_turn", "too_long", "turn_shape"] as const;
export const SPECULATIVE_OUTCOMES = ["off", "armed", "no_conversation", "too_long", "no_edge", "unfinished", "late_start", "busy_thinking", "busy_speaking", "busy_connecting", "refused_mode_thinking", "refused_mode_speaking", "refused_mode_connecting", "refused_reply_speaking", "refused_overlap_paused", "muted", "echo", "refused", "refused_off", "refused_not_spoken", "refused_surface", "refused_age", "refused_pending_ask", "refused_active_turn", "refused_too_long", "refused_turn_shape", "request_failed", "started", "interrupt_started", "confirmed", "discarded"] as const;
/** `refused_mode_*` / `refused_reply_speaking` / `refused_overlap_paused`: the edge partial came while the session would not start early, named by the
 * mode value (thinking, speaking, connecting), the reply audio flag alone, or a paused overlap; `muted`: the mic was muted. `busy_*` is the older
 * catch-all label, kept so stored records still validate; nothing writes it any more. */
export type TalkOverDecision = "none" | "confirmed" | "continued";
/** The optional labels and counts a client adds to its timing report, beside the speech-path stamps. */
export interface SttTimingExtras {
  head_ms?: number; offer_ms?: number; emit_ms?: number; ctx_enqueue?: string; ctx_emit?: string;
  speculative?: SpeculativeOutcome;
  early_release_ms?: number;
  edge_partials?: number;
  /** ECHO-GUARD-01: final transcripts that were Home's own voice and were dropped before this turn. */
  echo_drops?: number;
  barge_pause_ms?: number;
  barge_gate_blocked_ms?: number;
  barge_since_reply_ms?: number;
  barge_paused?: boolean;
  barge_outcome?: "stopped" | "resumed_noise" | "resumed_reaction" | "resumed_echo" | "none";
}

/** Additive client timing report; all playback fields remain optional for older clients. */
export const SttTimingReportSchema = z.object({
  t: z.literal("timing"), turn_id: z.string(), stt_ms: z.number().finite().nonnegative(),
  first_playback_ms: z.number().finite().nonnegative().optional(), first_sentence_ms: z.number().finite().nonnegative().optional(),
  cue_playback_ms: z.number().finite().nonnegative().optional(),
  head_ms: z.number().finite().nonnegative().optional(), offer_ms: z.number().finite().nonnegative().optional(), emit_ms: z.number().finite().nonnegative().optional(),
  ctx_enqueue: z.string().max(20).optional(), ctx_emit: z.string().max(20).optional(),
  speculative: z.enum(SPECULATIVE_OUTCOMES).optional(),
  barge_pause_ms: z.number().finite().nonnegative().optional(),
  barge_gate_blocked_ms: z.number().finite().nonnegative().optional(), barge_since_reply_ms: z.number().finite().nonnegative().optional(),
  barge_paused: z.boolean().optional(),
  barge_outcome: z.enum(["stopped", "resumed_noise", "resumed_reaction", "resumed_echo", "none"]).optional(),
  early_release_ms: z.number().finite().optional(), edge_partials: z.number().int().nonnegative().optional(), echo_drops: z.number().int().nonnegative().optional(),
}).strict();
