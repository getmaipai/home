// TURN-LINE-01: every spoken turn ends in exactly one outcome record, through the real duplex session.
import { describe, expect, test } from "bun:test";

import { createDuplexSession, type DuplexDeps } from "@/lib/duplexSession";
import { turnLine, turnRecord, type TurnRecord } from "@/lib/duplexTurnLine";

const SAMPLE_RATE = 16000;
const FRAME = (SAMPLE_RATE * 20) / 1000;
type Ev = { type: "speechStart" } | { type: "speechEnd" } | { type: "partial"; text: string } | { type: "final"; text: string } | { type: "unheard" };
const frame = (): Int16Array => new Int16Array(FRAME).fill(4000);
const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

async function run(script: Ev[][], opts: { reply?: DuplexDeps["reply"]; gate?: (text: string) => "allow" | "drop" | { action: "drop"; reason: string }; synth?: (s: string) => AsyncIterable<Int16Array>; frames?: number; closeAt?: number; advanceS?: number } = {}) {
  let clock = 1000;
  const records: TurnRecord[] = [];
  let n = 0;
  const deps = {
    transcribe: { push: () => script[n++] ?? [] },
    reply: opts.reply ?? (async function* () { yield "Sure thing."; }),
    synthesize: opts.synth ?? (() => ({ async *[Symbol.asyncIterator]() { yield new Int16Array(SAMPLE_RATE / 2); } })),
    now: () => clock,
    onTurn: (r: TurnRecord) => records.push(r),
    ...(opts.gate ? { utteranceGate: (i: { text: string }) => opts.gate!(i.text) } : {}),
  } as unknown as DuplexDeps;
  const session = createDuplexSession(deps, () => undefined);
  const total = opts.frames ?? 40;
  for (let i = 0; i < total; i += 1) {
    clock += opts.advanceS ?? 0.02;
    session.audio(frame());
    session.tick();
    await settle();
    if (opts.closeAt === i) session.close();
  }
  return { records, session };
}

const SAY: Ev[][] = [[{ type: "speechStart" }], [{ type: "partial", text: "what time" }], [{ type: "speechEnd" }, { type: "final", text: "what time is it" }]];

describe("the one line per spoken turn", () => {
  test("a turn that is answered ends answered, with each stage timed", async () => {
    const { records } = await run(SAY);
    expect(records.map((r) => r.outcome)).toEqual(["answered"]);
    expect(records[0]!.reason).toBe("model");
    expect(records[0]!.totalMs).toBeGreaterThanOrEqual(0);
    expect(turnLine(records[0]!)).toMatch(/^\[duplex\] turn outcome=answered reason=model .*total_ms=\d+$/u);
  });

  test("a line the gate drops ends dropped-not-addressed with the gate's reason, and the line holds no words", async () => {
    const { records } = await run(SAY, { gate: () => ({ action: "drop", reason: "judge_not_for_me" }) });
    expect(records.map((r) => [r.outcome, r.reason])).toEqual([["dropped-not-addressed", "judge_not_for_me"]]);
    expect(turnLine(records[0]!)).not.toContain("time");
  });

  test("sound with no words ends dropped-empty", async () => {
    const { records } = await run([[{ type: "speechStart" }], [{ type: "speechEnd" }, { type: "unheard" }]]);
    expect(records.map((r) => [r.outcome, r.reason])).toEqual([["dropped-empty", "not_heard"]]);
  });

  test("a model that throws ends error", async () => {
    const { records } = await run(SAY, { reply: async function* () { throw new Error("model down"); } });
    expect(records.map((r) => [r.outcome, r.reason])).toEqual([["error", "reply_failed"]]);
  });

  test("a model that says nothing ends error empty_reply", async () => {
    const { records } = await run(SAY, { reply: async function* () { /* nothing */ } });
    expect(records.map((r) => [r.outcome, r.reason])).toEqual([["error", "empty_reply"]]);
  });

  test("a voice that returns no audio ends error voice_no_audio", async () => {
    const { records } = await run(SAY, { synth: () => ({ async *[Symbol.asyncIterator]() { /* no frames */ } }) });
    expect(records.map((r) => [r.outcome, r.reason])).toEqual([["error", "voice_no_audio"]]);
  });

  test("a hub that closes mid-turn ends error closed_mid_turn", async () => {
    const { records } = await run(SAY, { reply: async function* () { await new Promise(() => undefined); }, closeAt: 6, frames: 8 });
    expect(records.map((r) => [r.outcome, r.reason])).toEqual([["error", "closed_mid_turn"]]);
  });

  test("a reply that never speaks within 30 seconds ends timeout", async () => {
    const { records } = await run(SAY, { reply: async function* () { await new Promise(() => undefined); }, frames: 14, advanceS: 5 });
    expect(records.map((r) => r.outcome)).toEqual(["timeout"]);
  });

  test("the record never carries more than the closed fields", () => {
    const rec = turnRecord({ heardAt: 1, speechEnd: 2, final: 2.4, gated: 2.5, replyStart: 2.5, firstText: 3, firstAudio: 3.5, sent: 3.6 }, "answered", "Model Reply!", 3.6);
    expect(turnLine(rec)).toBe("[duplex] turn outcome=answered reason=model_reply_ stt_ms=400 gate_ms=100 model_ms=500 tts_ms=500 send_ms=100 total_ms=1600");
  });
});
