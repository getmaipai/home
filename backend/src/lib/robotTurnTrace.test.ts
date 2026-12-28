// ROBOT-TRACE-01: the switchable robot turn trace. Off records and sends nothing; on, a turn reads back stage by stage.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";

import { createDuplexSession, type DuplexDeps, type DuplexMessage, type TranscriptEvent } from "@/lib/duplexSession";
import { __resetTurnTraceForTests, beginTurnTrace, formatTimeline, noteTurnStage, turnSpeechTimings, noteTurnWords, timelineFile, turnTraces, withoutWords } from "@/lib/robotTurnTrace";
import { setHouseholdSettingValue, setValue } from "@/lib/settings";
import { TURN_TRACE_KEY } from "@/settings/diagnosticKeys";

const turnTrace = (on: boolean) => { setHouseholdSettingValue(TURN_TRACE_KEY, on); };
const settle = async () => { for (let i = 0; i < 6; i += 1) await new Promise<void>((r) => setTimeout(r, 0)); };

function session(script: TranscriptEvent[][], extra: Partial<DuplexDeps> = {}) {
  const sent: DuplexMessage[] = [];
  let at = 0;
  let clock = 0;
  const deps: DuplexDeps = {
    trace: { begin: beginTurnTrace, note: noteTurnStage },
    transcribe: { push: () => script[at++] ?? [] },
    reply: async function* () { yield "It is three."; },
    synthesize: () => new Int16Array(3200),
    now: () => clock,
    ...extra,
  };
  const s = createDuplexSession(deps, (m) => sent.push(m));
  const run = async (frames: number) => { for (let i = 0; i < frames; i += 1) { clock += 0.02; s.audio(new Int16Array(320).fill(4000)); s.tick(); await settle(); } };
  return { s, sent, run };
}
const LINE: TranscriptEvent[][] = [[{ type: "speechStart" }], [{ type: "speechEnd" }, { type: "final", text: "what time is it" }]];
const traceMessages = (sent: DuplexMessage[]) => sent.filter((m) => !(m instanceof Uint8Array) && m.type === "trace") as { type: "trace"; on: boolean; id?: string }[];
const stages = () => turnTraces().flatMap((t) => t.stages.map((s) => s.stage));

beforeEach(() => { __resetTurnTraceForTests(); });
afterEach(() => { turnTrace(false); __resetTurnTraceForTests(); });

describe("robot turn trace", () => {
  test("speech_ended follows the utterance that was transcribed, not an earlier one with no words", () => {
    turnTrace(true);
    const t0 = Date.now();
    const id = beginTurnTrace(t0);
    noteTurnStage(id, "speech_ended", {}, t0 + 1_500);
    noteTurnStage(id, "speech_ended", {}, t0 + 9_200);
    noteTurnStage(id, "transcribed", { count: 5 }, t0 + 9_400);
    noteTurnStage(id, "speech_ended", {}, t0 + 12_000); // a later utterance does not move the measured one
    expect(turnSpeechTimings(turnTraces()[0]!).stt_ms).toBe(200);
  });

  test("off: nothing is recorded, written or sent to the robot", async () => {
    turnTrace(false);
    const { s, sent, run } = session(LINE);
    await run(20);
    expect(traceMessages(sent)).toEqual([]);
    expect(turnTraces()).toEqual([]);
    expect(existsSync(timelineFile())).toBe(false);
    s.close();
  });

  test("on: one turn reads back from sound to the robot finishing, with no words", async () => {
    turnTrace(true);
    const { s, sent, run } = session(LINE);
    await run(30);
    const id = traceMessages(sent)[0]!.id!;
    const generation = (sent.find((m) => !(m instanceof Uint8Array) && m.type === "audio") as { generation: number }).generation;
    s.robotTrace(id, "robot_received");
    s.robotTrace(id, "model_first_text", "forged");
    s.played(generation, 100_000);
    expect(turnTraces().length).toBe(1);
    expect(stages()).toEqual(["audio_received", "speech_started", "speech_ended", "transcribed", "reply_started", "model_first_text", "voice_first_audio", "sent_to_robot", "reply_sent", "robot_received", "robot_play_started", "robot_play_finished"]);
    const text = readFileSync(timelineFile(), "utf8");
    expect(text).toContain("Finished: the robot played the whole answer.");
    expect(text).toContain("15 characters");
    expect(text).not.toContain("what time");
    expect(statSync(timelineFile()).mode & 0o007).toBe(0);
    s.close();
  });

  test("on: a line the gate drops says why, and where it stopped", async () => {
    turnTrace(true);
    const { s, run } = session(LINE, { utteranceGate: (input) => { noteTurnStage(input.traceId, "not_addressed", { reason: "no_name" }); return "drop"; } });
    await run(10);
    expect(stages()).toEqual(["audio_received", "speech_started", "speech_ended", "transcribed", "not_addressed", "dropped"]);
    expect(formatTimeline(turnTraces())).toContain("reason: no name");
    expect(formatTimeline(turnTraces())).toContain("Stopped here:");
    s.close();
  });

  test("on: a reply the voice cannot speak is marked", async () => {
    turnTrace(true);
    const { s, run } = session(LINE, { synthesize: () => new Int16Array(0) });
    await run(10);
    expect(stages()).toContain("voice_failed");
    s.close();
  });

  test("switching off clears the record and tells the robot once", async () => {
    turnTrace(true);
    const { s, sent, run } = session([...LINE, [], [], [{ type: "speechStart" }], [{ type: "speechStart" }]]);
    await run(2);
    turnTrace(false);
    await run(20);
    expect(turnTraces()).toEqual([]);
    expect(existsSync(timelineFile())).toBe(false);
    expect(traceMessages(sent).filter((m) => !m.on).length).toBe(1);
    s.close();
  });

  test("a turn older than a day is gone", () => {
    turnTrace(true);
    const id = beginTurnTrace(Date.now() - 25 * 60 * 60 * 1000);
    noteTurnStage(id, "audio_received");
    expect(turnTraces()).toEqual([]);
  });

  test("a reason that is not a machine token is left out", () => {
    turnTrace(true);
    const id = beginTurnTrace();
    noteTurnStage(id, "dropped", { reason: "Sage said hello" });
    expect(turnTraces()[0]!.stages[0]!.reason).toBeUndefined();
  });
});

describe("words in the robot turn record (rule 6a exception)", () => {
  test.if(process.platform === "darwin")("only the service account and admins can read the files", () => {
    turnTrace(true);
    noteTurnWords(beginTurnTrace(), "heard", "what time is it");
    expect(statSync(timelineFile()).mode & 0o077).toBe(0);
    expect(execFileSync("/bin/ls", ["-le", timelineFile()]).toString()).toContain("group:admin inherited allow read");
  });

  test("the robot is told whether it may keep words, and spoken sentences are handed over", async () => {
    turnTrace(true);
    const said: string[] = [];
    const { s, sent, run } = session(LINE, { trace: { begin: beginTurnTrace, note: noteTurnStage, keepWords: () => true, reply: (_id, sentence) => { said.push(sentence); } } });
    await run(30);
    expect(traceMessages(sent).every((m) => (m as { words?: boolean }).words === true)).toBe(true);
    expect(said).toEqual(["It is three."]);
    s.close();
  });

  test("off: nothing is written", () => {
    turnTrace(false);
    noteTurnWords(beginTurnTrace(), "heard", "what time is it");
    expect(existsSync(timelineFile())).toBe(false);
  });

  test("on: heard and said back read in the file, and are stripped for anything else", () => {
    turnTrace(true);
    const id = beginTurnTrace();
    noteTurnWords(id, "heard", "what time is it");
    noteTurnWords(id, "reply", "It is three.");
    noteTurnWords(id, "reply", "Nearly four.");
    const text = readFileSync(timelineFile(), "utf8");
    expect(text).toContain('Heard: "what time is it"');
    expect(text).toContain('Said back: "It is three. Nearly four."');
    expect(JSON.stringify(withoutWords(turnTraces()))).not.toContain("what time");
  });

  test("switching it off deletes the file", async () => {
    turnTrace(true);
    noteTurnWords(beginTurnTrace(), "heard", "what time is it");
    expect(existsSync(timelineFile())).toBe(true);
    setValue({ id: "person-marlow", role: "owner" } as never, "household", TURN_TRACE_KEY, false);
    await settle();
    expect(existsSync(timelineFile())).toBe(false);
  });
});

describe("speech timings in the robot turn record (SPEECH-TIMING-01)", () => {
  const at = (stage: string, at_ms: number) => ({ stage, at_ms }) as never;
  const trace = (stages: unknown[]) => ({ id: "tr-1", surface: "robot", started_at: "2026-12-24T00:00:00.000Z", stages, provenance: "home:duplex", hlc: "x" }) as never;

  test("end of speech to final words, and first reply text to first sound", () => {
    const t = turnSpeechTimings(trace([at("speech_ended", 1200), at("transcribed", 1500), at("model_first_text", 2300), at("voice_first_audio", 2650)]));
    expect(t).toEqual({ stt_ms: 300, tts_first_audio_ms: 350 });
  });

  test("a missing stage leaves its timing null, never a guess", () => {
    expect(turnSpeechTimings(trace([at("speech_ended", 1200)]))).toEqual({ stt_ms: null, tts_first_audio_ms: null });
    expect(turnSpeechTimings(trace([at("transcribed", 100), at("speech_ended", 400)]))).toEqual({ stt_ms: null, tts_first_audio_ms: null });
  });

  test("a real turn shows both timings in the readable timeline and the API shape", async () => {
    turnTrace(true);
    const { s, run } = session(LINE);
    await run(30);
    const row = turnTraces()[0]!;
    const t = turnSpeechTimings(row);
    expect(t.stt_ms).not.toBeNull();
    expect(t.tts_first_audio_ms).not.toBeNull();
    expect(formatTimeline(turnTraces())).toContain(`Speech to words: ${t.stt_ms} ms; first answer words to first sound: ${t.tts_first_audio_ms} ms`);
    s.close();
  });
});
