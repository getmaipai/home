// Talk timing, step 3: the duplex session carries the gate's body cues to the robot, and answers the text the gate hands back
// when an offer was accepted. The session decides nothing here: it sends what it is given.
import { describe, expect, test } from "bun:test";
import { createDuplexSession, type DuplexDeps, type DuplexMessage, type GateResult } from "@/lib/duplexSession";

type TranscriptEvent = { type: "speechStart" } | { type: "speechEnd" } | { type: "partial"; text: string } | { type: "final"; text: string };

function micFrame(): Int16Array {
  return new Int16Array(320).fill(4000);
}

function makeFakes(finals: string[]) {
  let clock = 0;
  let pushed = 0;
  const sent: DuplexMessage[] = [];
  const replyInputs: string[] = [];
  const deps = {
    transcribe: { push(): TranscriptEvent[] { const text = finals[pushed]; pushed += 1; return text === undefined ? [] : [{ type: "speechEnd" }, { type: "final", text }]; } },
    async *reply(text: string) { replyInputs.push(text); yield "Okay."; },
    synthesize(): AsyncIterable<Int16Array> { return { async *[Symbol.asyncIterator]() { yield new Int16Array(4800); } }; },
    now: () => clock,
  } as unknown as DuplexDeps;
  return { deps, sent, replyInputs, advance(seconds: number) { clock += seconds; } };
}

const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
const cues = (sent: DuplexMessage[]) => sent.filter((m): m is Extract<DuplexMessage, { type: "cue" }> => !(m instanceof Uint8Array) && m.type === "cue");

describe("cues on the duplex socket", () => {
  test("a dropped line with a cue sends the cue and starts no reply", async () => {
    const f = makeFakes(["is it going to rain"]);
    f.deps.utteranceGate = (): GateResult => ({ action: "drop", cues: [{ type: "cue", cue: "offer", bearing_rad: 0.5 }] });
    const session = createDuplexSession(f.deps, (message) => f.sent.push(message));
    f.advance(0.02); session.audio(micFrame()); await settle();
    expect(cues(f.sent)).toEqual([{ type: "cue", cue: "offer", bearing_rad: 0.5 }]);
    expect(f.replyInputs).toEqual([]);
    session.close();
  });

  test("an accepted offer answers the text the gate hands back and sends relax first", async () => {
    const f = makeFakes(["tomorrow I mean"]);
    f.deps.utteranceGate = (): GateResult => ({ action: "allow", text: "is it going to rain tomorrow I mean", cues: [{ type: "cue", cue: "relax" }] });
    const session = createDuplexSession(f.deps, (message) => f.sent.push(message));
    f.advance(0.02); session.audio(micFrame()); await settle();
    expect(cues(f.sent)).toEqual([{ type: "cue", cue: "relax" }]);
    expect(f.replyInputs).toEqual(["is it going to rain tomorrow I mean"]);
    session.close();
  });

  test("the slow gate path does the same", async () => {
    const f = makeFakes(["is it going to rain", "tomorrow I mean"]);
    let call = 0;
    f.deps.safetyFirstGate = async (): Promise<GateResult> => {
      call += 1;
      return call === 1 ? { action: "drop", cues: [{ type: "cue", cue: "offer", bearing_rad: 0.5 }] } : { action: "allow", text: "is it going to rain tomorrow I mean", cues: [{ type: "cue", cue: "relax" }] };
    };
    const session = createDuplexSession(f.deps, (message) => f.sent.push(message));
    f.advance(0.02); session.audio(micFrame()); await settle();
    expect(cues(f.sent).map((c) => c.cue)).toEqual(["offer"]);
    expect(f.replyInputs).toEqual([]);
    f.advance(2); session.audio(micFrame()); await settle(); await settle();
    expect(cues(f.sent).map((c) => c.cue)).toEqual(["offer", "relax"]);
    expect(f.replyInputs).toEqual(["is it going to rain tomorrow I mean"]);
    session.close();
  });

  test("the old plain answers still work", async () => {
    const f = makeFakes(["hello robot", "hello again"]);
    let call = 0;
    f.deps.utteranceGate = (): GateResult => { call += 1; return call === 1 ? "drop" : "allow"; };
    const session = createDuplexSession(f.deps, (message) => f.sent.push(message));
    f.advance(0.02); session.audio(micFrame()); await settle();
    f.advance(2); session.audio(micFrame()); await settle();
    expect(cues(f.sent)).toEqual([]);
    expect(f.replyInputs).toEqual(["hello again"]);
    session.close();
  });
});
