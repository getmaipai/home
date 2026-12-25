// ONE-WIRE-04: a phrase the robot answers itself (brightness, alarm, head, games, repeat) is reported with `handled`.
// Home drops its own turn for that line and, when the robot sends a line to say, speaks it in the companion's voice.
import { describe, expect, test } from "bun:test";

import { createDuplexSession } from "@/lib/duplexSession";

const RATE = 16000;
const FRAME_MS = 20;
const frame = () => new Int16Array(320).fill(4000);
const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

function rig() {
  let clock = 0;
  let pushes = 0;
  const sent: Array<{ type?: string; generation?: number; value?: string }> = [];
  const spoken: string[] = [];
  const script: Array<Array<{ type: "final"; text: string }>> = [[{ type: "final", text: "make the screen brighter" }]];
  const deps = {
    transcribe: { push: () => { const batch = script[pushes] ?? []; pushes += 1; return [...batch]; } },
    async *reply() { yield "Sure, I can do that. "; await new Promise((r) => setTimeout(r, 80)); yield "Anything else?"; },
    synthesize: (sentence: string) => { spoken.push(sentence); return { async *[Symbol.asyncIterator]() { yield new Int16Array(Math.round(0.5 * RATE)); } }; },
    now: () => clock,
  };
  const session = createDuplexSession(deps as never, (msg) => { if (!(msg instanceof Uint8Array)) sent.push(msg as never); });
  const step = async () => { clock += FRAME_MS / 1000; session.audio(frame()); session.tick(); await settle(); };
  return { session: session as typeof session & { handled(line?: string): void }, sent, spoken, step };
}
const types = (sent: Array<{ type?: string }>, type: string) => sent.filter((m) => m.type === type);

describe("handled: the robot answered the line itself", () => {
  test("Home cuts its own reply and speaks the robot's line in its own voice", async () => {
    const { session, sent, spoken, step } = rig();
    for (let i = 0; i < 2; i += 1) await step();
    expect(types(sent, "audio")).toHaveLength(1); // Home's model reply began
    session.handled("The screen is brighter now.");
    await settle();
    await step();
    expect(types(sent, "flush").length).toBeGreaterThan(0);
    expect(types(sent, "audio")).toHaveLength(2);
    expect(spoken).toContain("The screen is brighter now.");
    expect(spoken).not.toContain("Anything else?");
    session.close();
  });
  test("with no line, Home cuts its reply and goes back to listening", async () => {
    const { session, sent, spoken, step } = rig();
    for (let i = 0; i < 2; i += 1) await step();
    session.handled();
    await settle();
    await step();
    expect(types(sent, "flush").length).toBeGreaterThan(0);
    expect(types(sent, "audio")).toHaveLength(1);
    expect(sent.filter((m) => m.type === "state").pop()?.value).toBe("listening");
    expect(spoken).not.toContain("Anything else?");
    await new Promise((r) => setTimeout(r, 120));
    expect(spoken).not.toContain("Anything else?");
    session.close();
  });
  test("a line that is far too long is cut to a sentence-sized one", async () => {
    const { session, spoken, step } = rig();
    for (let i = 0; i < 2; i += 1) await step();
    session.handled("x".repeat(5000));
    await settle();
    await step();
    expect(Math.max(0, ...spoken.map((s) => s.length))).toBeLessThanOrEqual(300);
    session.close();
  });
  test("retry cuts Home's early reply and answers the same line again, so a picture taken meanwhile is in its context", async () => {
    const { session, sent, step } = rig();
    for (let i = 0; i < 2; i += 1) await step();
    expect(types(sent, "audio")).toHaveLength(1);
    session.handled("", true);
    await settle();
    await step();
    expect(types(sent, "flush").length).toBeGreaterThan(0);
    expect(types(sent, "audio")).toHaveLength(2); // a second reply to the same words
    session.close();
  });
  test("each sentence Home speaks is sent first as an assistant transcript, so the robot can show and keep its words", async () => {
    const { sent, session, step } = rig();
    for (let i = 0; i < 4; i += 1) await step();
    await new Promise((r) => setTimeout(r, 150));
    await step();
    const said = sent.filter((m) => m.type === "transcript" && (m as { role?: string }).role === "assistant").map((m) => (m as { text?: string }).text);
    expect(said).toContain("Sure, I can do that. ");
    session.close();
  });
});
