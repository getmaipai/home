// Track 5 (speed): one stream wake reads only what changed, never the whole transcript.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createCodingSession } from "@/lib/codingSessions";
import { appendCodingMessage, replaceCodingMessageParts, type CodingPart } from "@/lib/codingTranscript";
import { codingChangeGeneration } from "@/lib/codingStream";
import { newStreamState, streamDelta } from "@/lib/codingStreamDelta";
import { input, owner, startRig } from "./codingRig";

let rig: ReturnType<typeof startRig>;
beforeEach(() => { rig = startRig(); });
afterEach(() => rig.restore());
const text = (t: string): CodingPart => ({ type: "text", text: t });

function prime(n: number) {
  const actor = owner(); const session = createCodingSession(actor, input());
  for (let i = 0; i < n; i++) appendCodingMessage({ sessionId: session.id, personId: actor.id, role: i % 2 ? "agent" : "user", parts: [text(`m${i}`)] });
  const state = newStreamState(0);
  const first = streamDelta(actor, session.id, state, codingChangeGeneration(session.id));
  return { actor, session, state, first };
}

describe("streamDelta", () => {
  test("one wake reads only the new messages", () => {
    const { actor, session, state, first } = prime(200);
    expect(first.frames.length).toBe(200);
    for (let i = 0; i < 3; i++) appendCodingMessage({ sessionId: session.id, personId: actor.id, role: "agent", parts: [text(`n${i}`)] });
    const wake = streamDelta(actor, session.id, state, codingChangeGeneration(session.id));
    expect(wake.rowsRead).toBe(3);
    expect(wake.frames.map((f) => (f as { seq: number }).seq)).toEqual([201, 202, 203]);
    const idle = streamDelta(actor, session.id, state, codingChangeGeneration(session.id));
    expect(idle.rowsRead).toBe(0); expect(idle.frames).toEqual([]);
  });

  test("a grown reply sends one update and reads one row", () => {
    const { actor, session, state } = prime(100);
    const target = appendCodingMessage({ sessionId: session.id, personId: actor.id, role: "agent", parts: [text("a")] });
    streamDelta(actor, session.id, state, codingChangeGeneration(session.id));
    replaceCodingMessageParts(actor.id, target.id, [text("ab")]);
    const wake = streamDelta(actor, session.id, state, codingChangeGeneration(session.id));
    expect(wake.rowsRead).toBe(1);
    expect(wake.frames).toHaveLength(1);
    expect((wake.frames[0] as { type: string }).type).toBe("coding_message_update");
  });

  test("a 5,000-message transcript wakes in milliseconds", () => {
    const { actor, session, state } = prime(5000);
    appendCodingMessage({ sessionId: session.id, personId: actor.id, role: "agent", parts: [text("tail")] });
    const gen = codingChangeGeneration(session.id);
    const t0 = performance.now();
    const wake = streamDelta(actor, session.id, state, gen);
    const ms = performance.now() - t0;
    expect(wake.rowsRead).toBe(1);
    expect(ms).toBeLessThan(25);
  });
});
