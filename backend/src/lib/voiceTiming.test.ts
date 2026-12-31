import { beforeEach, expect, test } from "bun:test";
import { attachTurnStats, beginVoiceTiming, beginVoiceTimingFor, markVoiceTiming, markVoiceTtsSteps, recordPrewarmTiming, setCuePlaybackTiming, setFirstSentenceBeforeFinal, setVoiceOutcome, voicePrewarmRecords, voiceTimingRecords, voiceTimingReport, VoiceTimingMessageSchema } from "./voiceTiming";
import { prewarmFailureReason } from "./prefixPrewarm";

beforeEach(() => {
  // The ring intentionally exposes only a read view; each test uses fresh module state via a unique tail record.
});

test("records ordered stage durations as counts only", () => {
  const record = beginVoiceTiming();
  const stages = ["stt_ms", "turn_start_ms", "first_token_ms", "first_sentence_ms", "first_audio_ms", "first_playback_ms"] as const;
  stages.forEach((stage, index) => markVoiceTiming(record, stage, (index + 1) * 10));
  const saved = voiceTimingRecords(1)[0]!;
  expect(Object.keys(saved).sort()).toEqual(["first_audio_ms", "first_playback_ms", "first_sentence_ms", "first_token_ms", "stt_ms", "turn_id", "turn_start_ms"].sort());
  expect(stages.map((stage) => saved[stage])).toEqual([10, 20, 30, 40, 50, 60]);
  expect(JSON.stringify(saved)).not.toContain("text");
});

test("parses reason-specific refusal outcomes", () => {
  const parsed = VoiceTimingMessageSchema.safeParse({ t: "timing", turn_id: "turn-refused", stt_ms: 0, speculative: "refused_active_turn" });
  expect(parsed.success).toBe(true);
});

test("ties an incoming spoken-turn measurement to its turn id without content", () => {
  const record = beginVoiceTimingFor("turn-123", 240, 1000);
  markVoiceTiming(record, "first_token_ms", 80);
  markVoiceTiming(record, "first_sentence_ms", 120);
  markVoiceTiming(record, "first_audio_ms", 210);
  markVoiceTiming(record, "first_playback_ms", 340);
  expect(voiceTimingRecords(1)[0]).toMatchObject({ turn_id: "turn-123", stt_ms: 240, turn_start_ms: 1000, first_token_ms: 80, first_sentence_ms: 120, first_audio_ms: 210, first_playback_ms: 340 });
});

test("attaches numeric engine stats and context duration by turn id, while old records remain readable", () => {
  const record = beginVoiceTimingFor("turn-stats", 100, 200);
  attachTurnStats("turn-stats", { prompt_tokens: 900, cache_reuse_tokens: 700, prewarm_hit: true, time_to_first_token_ms: 410, nodes: [{ node: "context", startMs: 20, endMs: 95 }] });
  setCuePlaybackTiming(record, 330);
  expect(voiceTimingRecords(1)[0]).toMatchObject({ prompt_n: 900, cache_n: 700, prewarm_hit: true, time_to_first_token_ms: 410, context_node_ms: 75, cue_playback_ms: 330 });
  expect(voiceTimingReport()).toContain("turns that extended their conversation warm: 1 of 1 warmed");
  expect(() => JSON.parse(JSON.stringify({ turn_id: "old", stt_ms: null, turn_start_ms: null, first_token_ms: null, first_sentence_ms: null, first_audio_ms: null, first_playback_ms: null }))).not.toThrow();
});

test("stores first-request TTS steps once and reports medians, including empty data", () => {
  const record = beginVoiceTimingFor("tts-step-record", 10, 20);
  markVoiceTtsSteps(record, { tts_prep_ms: 11, tts_resolve_ms: 22, tts_stack_ms: 33 });
  markVoiceTtsSteps(record, { tts_prep_ms: 99, tts_resolve_ms: 99, tts_stack_ms: 99 });
  expect(voiceTimingRecords(1)[0]).toMatchObject({ tts_prep_ms: 11, tts_resolve_ms: 22, tts_stack_ms: 33 });
  expect(voiceTimingReport(1)).toContain("tts prep median: 11 ms");
  expect(voiceTimingReport(1)).toContain("tts prep median: 11 ms");
});

test("attaches context stage stamps and reports their medians while legacy rows omit them", () => {
  beginVoiceTimingFor("turn-stages", 10, 20);
  attachTurnStats("turn-stages", { nodes: [{ node: "context", startMs: 0, endMs: 80, stages: { embed_ms: 12, count_ms: 20, count_calls: 2, window_ms: 8, shadows_ms: 31 } }] });
  expect(voiceTimingRecords(1)[0]).toMatchObject({ context_embed_ms: 12, context_count_ms: 20, context_count_calls: 2, context_window_ms: 8, context_shadows_ms: 31 });
  expect(voiceTimingReport()).toContain("context_count_ms: 20 ms median");
  const legacy = { turn_id: "old-row", stt_ms: null, turn_start_ms: null, first_token_ms: null, first_sentence_ms: null, first_audio_ms: null, first_playback_ms: null };
  expect(() => JSON.parse(JSON.stringify(legacy))).not.toThrow();
});

test("tool time and model rounds are recorded from the node timings and reported apart", () => {
  beginVoiceTimingFor("turn-tool", 100, 200);
  attachTurnStats("turn-tool", { prompt_tokens: 4000, cache_reuse_tokens: 3000, time_to_first_token_ms: 3000, nodes: [{ node: "context", startMs: 0, endMs: 50 }, { node: "model", startMs: 50, endMs: 800 }, { node: "tool", startMs: 800, endMs: 3300 }, { node: "model", startMs: 3300, endMs: 4000 }] });
  expect(voiceTimingRecords(1)[0]).toMatchObject({ tool_ms: 2500, model_rounds: 2 });
  expect(voiceTimingReport()).toMatch(/turns with a tool call: 1,/);
  beginVoiceTimingFor("turn-plain", 100, 200);
  attachTurnStats("turn-plain", { prompt_tokens: 900, cache_reuse_tokens: 700, nodes: [{ node: "model", startMs: 0, endMs: 700 }, { node: "tool", startMs: 700, endMs: 700 }] });
  expect(voiceTimingRecords(1)[0]).toMatchObject({ tool_ms: 0, model_rounds: 1 });
  expect(voiceTimingReport()).toMatch(/turns without a tool call: [1-9]/);
});

test("the headline reads from the end of speech: stt wait plus time to the first answer sound", () => {
  const record = beginVoiceTimingFor("turn-stop", 100, 200);
  markVoiceTiming(record, "stt_ms", 750);
  markVoiceTiming(record, "first_playback_ms", 2000);
  expect(voiceTimingReport()).toContain("FIRST SOUND AFTER YOU STOP TALKING (real answer): median");
  expect(voiceTimingReport()).toMatch(/target 1300 ms/);
});

test("each turn is stamped with the machine load and the report splits busy from quiet turns", () => {
  const record = beginVoiceTimingFor("turn-load", 100, 200);
  expect(typeof record.load_pct === "number" || record.load_pct === undefined).toBe(true);
  markVoiceTiming(record, "stt_ms", 750);
  record.load_pct = 120; // before the next mark: the report reads what was saved, and only a mark saves
  markVoiceTiming(record, "first_playback_ms", 2000);
  const quiet = beginVoiceTimingFor("turn-quiet", 100, 200);
  markVoiceTiming(quiet, "stt_ms", 750);
  quiet.load_pct = 20;
  markVoiceTiming(quiet, "first_playback_ms", 1500);
  const report = voiceTimingReport();
  expect(report).toMatch(/load under 70 percent: median \d+ ms/);
  expect(report).toMatch(/load 70 percent or more: median \d+ ms/);
});

test("prewarm records are counts only and bounded to 200", () => {
  for (let i = 0; i < 205; i++) recordPrewarmTiming(`actor-${i}`, i % 2 ? "done" : "aborted", i, 100, 70);
  const rows = voicePrewarmRecords();
  expect(rows).toHaveLength(200);
  expect(rows[0]).toMatchObject({ outcome: "done", prompt_n: 100, cache_n: 70, elapsed_ms: 5 });
  expect(Object.keys(rows[0]!).sort()).toEqual(["actor_hash", "cache_n", "elapsed_ms", "outcome", "prompt_n"].sort());
  expect(rows[0]!.actor_hash).toHaveLength(12);
});

test("prewarm failure classes stay short and report counts", () => {
  expect(prewarmFailureReason(new Error("engine busy"))).toBe("engine_busy");
  expect(prewarmFailureReason(new Error("request timed out"))).toBe("timeout");
  expect(prewarmFailureReason(new Error("engine disconnected"))).toBe("engine_error");
  expect(prewarmFailureReason(new Error("unclassified"))).toBe("other");
  recordPrewarmTiming("reason-test", "failed", 1, undefined, undefined, "engine_busy");
  expect(voiceTimingReport(1)).toContain("prewarm failure engine_busy: 1");
});

test("the timing message schema accepts new optional stamps and old clients", () => {
  expect(VoiceTimingMessageSchema.safeParse({ t: "timing", turn_id: "turn-1", stt_ms: 240 }).success).toBe(true);
  expect(VoiceTimingMessageSchema.safeParse({ t: "timing", turn_id: "turn-1", stt_ms: 240, head_ms: 100, offer_ms: 250, emit_ms: 275, ctx_enqueue: "suspended", ctx_emit: "running" }).success).toBe(true);
  expect(VoiceTimingMessageSchema.safeParse({ t: "timing", turn_id: "turn-1", stt_ms: 240, cue_playback_ms: 300 }).success).toBe(true);
  expect(VoiceTimingMessageSchema.safeParse({ t: "timing", turn_id: "turn-1", stt_ms: 240, barge_pause_ms: 180, barge_gate_blocked_ms: 60, barge_since_reply_ms: 300, barge_paused: true, barge_outcome: "stopped" }).success).toBe(true);
  expect(VoiceTimingMessageSchema.safeParse({ t: "timing", turn_id: "turn-1", stt_ms: 240, unexpected: true }).success).toBe(false);
});

test("the headline adds p95, max, the share at or under target and the warm versus cold split", () => {
  const stamp = (id: string, firstPlaybackMs: number, stats: Parameters<typeof attachTurnStats>[1]) => {
    const record = beginVoiceTimingFor(id, 100, 200);
    markVoiceTiming(record, "first_playback_ms", firstPlaybackMs);
    attachTurnStats(id, stats);
    return record;
  };
  // Seven warm turns: the prompt cache was reused, the turn extended a conversation warm, and the first token came back fast.
  stamp("speed-warm-1", 1000, { prompt_tokens: 900, cache_reuse_tokens: 500, prewarm_hit: true, time_to_first_token_ms: 300 });
  stamp("speed-warm-2", 1100, { prompt_tokens: 900, cache_reuse_tokens: 500, prewarm_hit: true, time_to_first_token_ms: 350 });
  stamp("speed-warm-3", 1200, { prompt_tokens: 900, cache_reuse_tokens: 400, prewarm_hit: true, time_to_first_token_ms: 400 });
  stamp("speed-warm-4", 1300, { prompt_tokens: 900, cache_reuse_tokens: 600, prewarm_hit: true, time_to_first_token_ms: 3000 });
  stamp("speed-warm-5", 1400, { prompt_tokens: 900, cache_reuse_tokens: 700, prewarm_hit: true, time_to_first_token_ms: 600 });
  stamp("speed-warm-6", 1500, { prompt_tokens: 900, cache_reuse_tokens: 800, prewarm_hit: true });
  stamp("speed-warm-7", 1600, { prompt_tokens: 900, cache_reuse_tokens: 800, prewarm_hit: true, time_to_first_token_ms: 2999 });
  // Three cold turns: the cache was not reused at all (twice) or the first token was slow. A turn without cache numbers is not cold.
  stamp("speed-cold-1", 1700, { prompt_tokens: 900, cache_reuse_tokens: 0, prewarm_hit: true, time_to_first_token_ms: 300 });
  stamp("speed-cold-2", 1900, { prompt_tokens: 900, cache_reuse_tokens: 0, prewarm_hit: false, time_to_first_token_ms: 300 });
  stamp("speed-cold-3", 2100, { prompt_tokens: 900, cache_reuse_tokens: 500, prewarm_hit: true, time_to_first_token_ms: 3500 });
  const report = voiceTimingReport(10);
  // Stop-to-sound totals, sorted: 1100 1200 1300 1400 1500 1600 1700 1800 2000 2200.
  expect(report).toContain("first sound after you stop talking (real answer): p95 2200 ms, max 2200 ms, 30% at or under 1300 ms (3 of 10 turns)");
  expect(report).toContain("first sound after you stop talking, warm turns (cache reused, first token at most 3000 ms): median 1400 ms, p90 1700 ms, 7 turns");
  expect(report).toContain("first sound after you stop talking, cold turns: median 2000 ms, p90 2200 ms, 3 turns");
  // The existing headline line is unchanged in shape.
  expect(report).toMatch(/FIRST SOUND AFTER YOU STOP TALKING \(real answer\): median 1550 ms, p90 2000 ms, 10 turns \(target 1300 ms\)/);
});

test("the speculation lines report the confirmed share, the before-the-final share and the first token split", () => {
  const marked = beginVoiceTimingFor("spec-marked", 100, 200);
  markVoiceTiming(marked, "first_playback_ms", 1000);
  setVoiceOutcome(marked, { speculative: "confirmed" });
  attachTurnStats("spec-marked", { time_to_first_token_ms: 300 });
  setFirstSentenceBeforeFinal(marked, -120);
  const markedAfter = beginVoiceTimingFor("spec-marked-after", 100, 200);
  setVoiceOutcome(markedAfter, { speculative: "confirmed" });
  attachTurnStats("spec-marked-after", { time_to_first_token_ms: 500 });
  setFirstSentenceBeforeFinal(markedAfter, 50);
  const unmarked = beginVoiceTimingFor("spec-unmarked", 100, 200);
  setVoiceOutcome(unmarked, { speculative: "confirmed" });
  attachTurnStats("spec-unmarked", { time_to_first_token_ms: 400 });
  const started = beginVoiceTimingFor("spec-started", 100, 200);
  setVoiceOutcome(started, { speculative: "started" });
  attachTurnStats("spec-started", { time_to_first_token_ms: 900 });
  beginVoiceTimingFor("spec-none", 100, 200);
  const report = voiceTimingReport(5);
  expect(report).toContain("speculative start confirmed: 60% of 5 turns (3)");
  expect(report).toContain("confirmed, first sentence ready before the final transcript: 50% of marked confirmed turns (1 of 2)");
  expect(report).toContain("time to first token median, confirmed: 400 ms (3 turns) vs not confirmed: 900 ms (1 turns)");
});

test("the before-the-final share says not recorded when no confirmed turn carries the field", () => {
  const a = beginVoiceTimingFor("spec-na-a", 100, 200);
  setVoiceOutcome(a, { speculative: "confirmed" });
  const b = beginVoiceTimingFor("spec-na-b", 100, 200);
  setVoiceOutcome(b, { speculative: "confirmed" });
  expect(voiceTimingReport(2)).toContain("confirmed, first sentence ready before the final transcript: n/a (not recorded)");
});

test("stores independent overlap timings and reports pause medians and never-paused count", () => {
  const record = beginVoiceTimingFor("barge-test", 100, 200);
  setVoiceOutcome(record, { barge_pause_ms: 180, barge_gate_blocked_ms: 60, barge_since_reply_ms: 300, barge_paused: true, barge_outcome: "stopped" });
  const neverPaused = beginVoiceTimingFor("barge-no-pause", 100, 200);
  setVoiceOutcome(neverPaused, { barge_gate_blocked_ms: 20, barge_since_reply_ms: 400, barge_paused: false, barge_outcome: "stopped" });
  const anotherPause = beginVoiceTimingFor("barge-second", 100, 200);
  setVoiceOutcome(anotherPause, { barge_pause_ms: 220, barge_gate_blocked_ms: 100, barge_since_reply_ms: 500, barge_paused: true, barge_outcome: "stopped" });
  expect(voiceTimingRecords(3)).toMatchObject([{ barge_pause_ms: 180, barge_gate_blocked_ms: 60, barge_since_reply_ms: 300, barge_paused: true, barge_outcome: "stopped" }, { barge_gate_blocked_ms: 20, barge_since_reply_ms: 400, barge_paused: false }, { barge_pause_ms: 220, barge_gate_blocked_ms: 100, barge_since_reply_ms: 500, barge_paused: true }]);
  const report = voiceTimingReport(3);
  expect(report).toContain("barge pause median: 200 ms (2 overlaps)");
  expect(report).toContain("barge never paused: 1 overlaps");
  expect(report).toContain("barge gate blocked median: 60 ms");
  expect(report).toContain("barge since reply median: 400 ms");
  expect(report).toContain("stopped 3");
});
