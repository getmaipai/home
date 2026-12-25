// ONE-WIRE-03: `voice.duplex` off means take-turns on the same socket, not a missing route. While a reply is active the
// microphone is not listened to at all: nothing cuts the reply and nothing opens a new turn. When the reply ends, listening resumes.
import { describe, expect, test } from "bun:test";

import { createDuplexSession } from "@/lib/duplexSession";

const RATE = 16000;
const FRAME_MS = 20;
const frame = () => new Int16Array(320).fill(4000);
const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

function rig(takeTurns: boolean) {
  let clock = 0;
  let pushes = 0;
  const sent: unknown[] = [];
  const script: Array<Array<{ type: "final"; text: string }>> = [[{ type: "final", text: "read the summary" }], [], [], [{ type: "final", text: "stop" }]];
  const deps = {
    transcribe: { push: () => { const batch = script[pushes] ?? []; pushes += 1; return [...batch]; } },
    async *reply() { yield "Alpha beta gamma."; yield "Delta epsilon zeta."; },
    synthesize: () => ({ async *[Symbol.asyncIterator]() { yield new Int16Array(Math.round(0.5 * RATE)); } }),
    now: () => clock,
    ...(takeTurns ? { takeTurns: () => true } : {}),
  };
  const session = createDuplexSession(deps as never, (msg) => sent.push(msg));
  const step = async () => { clock += FRAME_MS / 1000; session.audio(frame()); session.tick(); await settle(); };
  return { session, sent, step, pushes: () => pushes };
}
const flushes = (sent: unknown[]) => sent.filter((m) => (m as { type?: string }).type === "flush");

describe("take-turns mode on the two-way socket", () => {
  test("a stop word during a reply does not cut it, and the microphone is not even transcribed while it plays", async () => {
    const { session, sent, step, pushes } = rig(true);
    for (let i = 0; i < 3; i += 1) await step();
    const before = pushes();
    await step(); // the "stop" frame
    expect(flushes(sent)).toHaveLength(0);
    expect(pushes()).toBe(before);
    session.close();
  });
  test("with take-turns off the same stop word still cuts the reply (full duplex is unchanged)", async () => {
    const { session, sent, step } = rig(false);
    for (let i = 0; i < 4; i += 1) await step();
    expect(flushes(sent).length).toBeGreaterThan(0);
    session.close();
  });
});
