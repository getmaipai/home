// A bot that buffers reply audio gets it further ahead, and a slow voice engine is given a head start per sentence.
import { describe, expect, test } from "bun:test";
import { createDuplexSession, type DuplexDeps } from "@/lib/duplexSession";
import { createDuplexSocket } from "@/routes/voiceDuplex";

const RATE = 16000;
const ms = (bytes: number) => bytes / 32;
type Sent = { type?: string; value?: string } | Uint8Array;
const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

/** A speech engine on the test's clock: each sentence is `lengthMs` long and is made at `factor` times real time, 40 ms of audio a frame. */
function rig(options: { factor: number; lengthMs?: number; sentences?: string[] }) {
  const { factor, lengthMs = 2000, sentences = ["This sentence takes about two seconds."] } = options;
  let clock = 0;
  const waiting: { due: number; done: () => void }[] = [];
  const sent: Sent[] = [];
  const state = { factor };
  async function* voice(): AsyncIterable<Int16Array> {
    const start = clock;
    for (let made = 40; made <= lengthMs; made += 40) {
      await new Promise<void>((done) => waiting.push({ due: start + made / state.factor / 1000, done }));
      yield new Int16Array((40 * RATE) / 1000);
    }
  }
  let pushes = 0;
  const deps = {
    transcribe: { push: () => (pushes++ === 0 ? [{ type: "speechEnd" }, { type: "final", text: "Tell me something." }] : []) },
    reply: async function* () { for (const sentence of sentences) yield sentence; },
    synthesize: () => voice(),
    now: () => clock,
  } as unknown as DuplexDeps;
  const session = createDuplexSession(deps, (message) => sent.push(message as Sent));
  const audioMs = () => sent.reduce((sum, m) => sum + (m instanceof Uint8Array ? ms(m.byteLength) : 0), 0);
  /** 20 ms of the call: the engine makes what is due, then the session paces it out. */
  async function step() {
    clock += 0.02;
    await settle();
    while (waiting[0] && waiting[0].due <= clock + 1e-9) { waiting.shift()!.done(); await settle(); } // a fast engine makes several frames a step
    session.tick();
  }
  async function run(seconds: number, each?: () => void) {
    for (let i = 0; i < Math.round(seconds * 50); i += 1) { await step(); each?.(); }
  }
  const start = async () => { clock += 0.02; session.audio(new Int16Array(320).fill(4000)); await settle(); };
  /** The most the sent audio ever trailed the play clock, started at the first frame; 0 means it never ran dry. */
  async function behind(seconds: number): Promise<number> {
    let firstAt: number | null = null;
    let worst = 0;
    const from = audioMs();
    await run(seconds, () => {
      const made = audioMs() - from;
      if (firstAt === null) { if (made > 0) firstAt = clock; return; }
      if (made < lengthMs * sentences.length) worst = Math.max(worst, (clock - firstAt) * 1000 - made);
    });
    expect(audioMs() - from).toBe(lengthMs * sentences.length);
    return worst;
  }
  return { session, sent, state, run, start, behind, audioMs, clock: () => clock };
}

const states = (sent: Sent[]) => sent.flatMap((m) => (!(m instanceof Uint8Array) && m.type === "state" ? [m.value] : []));

describe("playout buffer send-ahead", () => {
  test("a buffering bot is sent one second ahead, others 200 ms (plan RV1)", async () => {
    for (const [buffers, most] of [[false, 220], [true, 1040]] as const) {
      const r = rig({ factor: 20 });
      r.session.setPlayoutBuffer(buffers);
      await r.start();
      await r.run(0.2);
      expect(r.audioMs()).toBeGreaterThan(most - 100);
      expect(r.audioMs()).toBeLessThanOrEqual(most + 200);
    }
  });

  test("with the engine at 0.8 the sent audio never falls behind the play clock (plan RV1)", async () => {
    const r = rig({ factor: 0.8 });
    r.session.setPlayoutBuffer(true);
    await r.start();
    await r.run(4); // the first sentence is how the hub learns the engine's pace
    r.session.handled("Say it again please, the whole thing."); // a second sentence from the same slow engine
    expect(await r.behind(5)).toBeLessThanOrEqual(0);
  });

  test("an engine that keeps up is not held (plan RV1)", async () => {
    const r = rig({ factor: 3 });
    await r.start();
    await r.run(3);
    const before = r.audioMs();
    r.session.handled("And another line.");
    await r.run(0.06);
    expect(r.audioMs()).toBeGreaterThan(before);
  });

  test("a reply that is all sent but not all played still counts as speaking (plan RV1)", async () => {
    const r = rig({ factor: 40, lengthMs: 800 });
    r.session.setPlayoutBuffer(true);
    await r.start();
    await r.run(0.3);
    expect(r.audioMs()).toBe(800);
    expect(states(r.sent).at(-1)).toBe("speaking");
    r.session.played(1, 800);
    await r.run(0.04);
    expect(states(r.sent).at(-1)).toBe("listening");
  });

  test("a bot that stops reporting does not keep the reply open (plan RV1)", async () => {
    const r = rig({ factor: 40, lengthMs: 800 });
    r.session.setPlayoutBuffer(true);
    await r.start();
    await r.run(4);
    expect(states(r.sent).at(-1)).toBe("listening");
  });
});

describe("over the socket", () => {
  test("a hello that declares playout_buffer is what sends further ahead (plan RV1)", async () => {
    const sentFor = async (capabilities: string[]) => {
      let line: unknown[] = [{ type: "final", text: "Tell me something." }];
      const deps = { transcribe: { push: () => line.splice(0) }, reply: async function* () { yield "Two seconds of speech."; }, synthesize: () => new Int16Array(2 * RATE), now: () => 100 } as unknown as DuplexDeps;
      let bytes = 0;
      const socket = createDuplexSocket(deps, { send: (data) => { if (typeof data !== "string") bytes += data.byteLength; } });
      socket.message(JSON.stringify({ type: "hello", endpoint: "local", capabilities }));
      socket.message(new ArrayBuffer(640));
      await settle();
      socket.tick();
      socket.close();
      return ms(bytes);
    };
    expect(await sentFor([])).toBe(200);
    expect(await sentFor(["playout_buffer"])).toBe(1000);
  });
});
