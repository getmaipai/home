// SOFT-WORD-01 review round 2: a kept clip (soft word or look wake) starts nothing before the addressed verdict: no early model start, no ambient
// listening on its audio, and a gate that throws fails closed.
import { describe, expect, test } from "bun:test";
import { createDuplexSession, type DuplexDeps, type DuplexMessage, type GateResult, type TranscriptEvent } from "@/lib/duplexSession";

const settle = async () => { for (let i = 0; i < 6; i += 1) await new Promise<void>((r) => setTimeout(r, 0)); };
const TEXT = "Reachy, what is the weather going to be like tomorrow afternoon";

function build(extra: Partial<DuplexDeps> = {}) {
  const sent: DuplexMessage[] = [];
  const calls = { edge: 0, ambient: 0, replies: 0 };
  let at = 0;
  let clock = 0;
  const script: TranscriptEvent[][] = [[{ type: "speechStart" }], [{ type: "partial", text: TEXT, edge: true }], [{ type: "speechEnd" }, { type: "final", text: TEXT }]];
  const deps: DuplexDeps = {
    transcribe: { push: () => script[at++] ?? [] },
    reply: async function* () { calls.replies += 1; yield "Sunny."; },
    synthesize: () => new Int16Array(3200),
    now: () => clock,
    edge: () => { calls.edge += 1; },
    ambient: { push: () => { calls.ambient += 1; }, onSound: () => undefined, close: () => undefined } as never,
    overheard: { accept: () => true },
    ...extra,
  };
  const s = createDuplexSession(deps, (m) => sent.push(m));
  const run = async (frames: number) => { for (let i = 0; i < frames; i += 1) { clock += 0.02; s.audio(new Int16Array(320).fill(4000)); s.tick(); await settle(); } };
  const cues = () => sent.filter((m) => !(m instanceof Uint8Array) && m.type === "cue").map((m) => (m as { cue: string }).cue);
  return { s, run, calls, cues };
}
const CLIP = { startedMsAgo: 3000, endedMsAgo: 1000 };

describe("a kept clip starts nothing before the verdict", () => {
  test("no early model start from a clip's partial words, soft word or look wake; a live line still has one", async () => {
    for (const woke of ["soft_word", undefined] as const) {
      const clip = build();
      clip.s.overheard(CLIP, woke);
      await clip.run(8);
      expect(clip.calls.edge, `woke ${woke}`).toBe(0);
      clip.s.close();
    }
    const live = build();
    await live.run(8);
    expect(live.calls.edge).toBe(1);
    live.s.close();
  });

  test("a clip's audio is not handed to the ambient sound listener; live audio is", async () => {
    const clip = build();
    clip.s.overheard(CLIP, "soft_word");
    await clip.run(60);
    const duringClip = clip.calls.ambient;
    expect(duringClip).toBe(0);
    clip.s.close();
    const live = build();
    await live.run(8);
    expect(live.calls.ambient).toBeGreaterThan(0);
    live.s.close();
  });

  test("a gate that throws drops the clip: no answer, a relax cue for a soft word, nothing started", async () => {
    const throwing: Partial<DuplexDeps> = { safetyFirstGate: async (): Promise<GateResult> => { throw new Error("gate down"); } };
    for (const woke of ["soft_word", undefined] as const) {
      const clip = build(throwing);
      clip.s.overheard(CLIP, woke);
      await clip.run(130); // the clip is 100 frames and its words are judged when it is over
      expect(clip.calls.replies, `woke ${woke}`).toBe(0);
      if (woke) expect(clip.cues()).toEqual(["relax"]);
      clip.s.close();
    }
  });

  test("a live line whose gate throws is still answered, as before", async () => {
    const live = build({ safetyFirstGate: async (): Promise<GateResult> => { throw new Error("gate down"); } });
    await live.run(60);
    expect(live.calls.replies).toBe(1);
    live.s.close();
  });
});
