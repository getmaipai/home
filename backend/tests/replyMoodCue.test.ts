// The reply's mood on the two-way socket (docs/design/two-way-reply-mood-2026-12-25.md, architect MOOD-WIRE-A: APPROVED). One optional, additive
// cue `{type:"cue",cue:"mood",mood}`, sent before the sentence it colors, only to a robot that declared `reply_mood` in its hello.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { people } from "@/db/schema";
import { issueDeviceToken } from "@/lib/deviceTokens";
import { makeDuplexDeps } from "@/lib/duplexDeps";
import type { TranscriptEvent } from "@/lib/duplexSession";
import { REPLY_MOODS, isRobotCueMessage, isRobotMoodCueMessage, replyMoodFor, robotMoodCue } from "@/lib/robotAddressedCue";
import { __setStackClientForTests } from "@/lib/stackEngine";
import { createDuplexSocket } from "@/routes/voiceDuplex";
import { TestClient } from "./client";
import { resetDb } from "./reset-db";

beforeEach(() => { resetDb(); __setStackClientForTests({ speakerEmbedding: async () => { throw new Error("no engine in this test"); } } as never); });
afterEach(() => __setStackClientForTests(null));

describe("the mood cue message", () => {
  test("it is one of the shared names, and only those are built or accepted", () => {
    expect(REPLY_MOODS).toContain("happy");
    expect(robotMoodCue("happy")).toEqual({ type: "cue", cue: "mood", mood: "happy" });
    expect(robotMoodCue("not-a-mood")).toBeNull();
    expect(isRobotMoodCueMessage({ type: "cue", cue: "mood", mood: "sad" })).toBe(true);
    expect(isRobotMoodCueMessage({ type: "cue", cue: "mood", mood: "bogus" })).toBe(false);
    expect(isRobotCueMessage({ type: "cue", cue: "notice" })).toBe(true);
  });

  test("the turn's own signal maps to a name, or to none when no face should show", () => {
    expect(replyMoodFor("happiness")).toBe("happy");
    expect(replyMoodFor("sadness")).toBe("sad");
    expect(replyMoodFor("surprise")).toBe("surprised");
    expect(replyMoodFor("anger")).toBe("angry");
    for (const none of ["neutral", "fear", "disgust", undefined]) expect(replyMoodFor(none as string | undefined)).toBeNull();
  });
});

/** A robot says one line over the real socket; the turn's signal is happy. Returns what Home sent, in order. */
async function say(hello: Record<string, unknown>) {
  await new TestClient().post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  const actor = db.select().from(people).where(eq(people.displayName, "Sage")).get()!;
  const robot = issueDeviceToken(actor.id, "robot", "Reachy");
  const runTurn = (async () => ({
    ok: true, kind: "stream", conversationId: "c1", cueSuppressed: false,
    signal: { expressed_emotion: "happiness", emotion_intensity: "high", repair: "none", target: "self" },
    status: { drain: () => [] }, finalize: () => undefined,
    tokens: (async function* () { yield "That is wonderful news."; })(),
  })) as never;
  const deps = makeDuplexDeps(actor, runTurn, robot.deviceId);
  let next: TranscriptEvent[] = [];
  deps.transcribe = { push: () => next.splice(0) };
  deps.synthesize = () => new Int16Array(9600);
  const sent: unknown[] = [];
  const socket = createDuplexSocket(deps, { send: (data) => sent.push(data) });
  socket.message(JSON.stringify({ type: "hello", endpoint: "local", device: "Reachy", woke: "wake_word", ...hello }));
  next = [{ type: "final", text: "I got the job" }];
  socket.message(new ArrayBuffer(640));
  for (let i = 0; i < 80; i += 1) { socket.tick(); await new Promise((resolve) => setTimeout(resolve, 10)); }
  socket.close();
  return sent.filter((m): m is string => typeof m === "string").map((m) => JSON.parse(m) as Record<string, unknown>);
}

describe("on the two-way socket", () => {
  test("a robot that declares reply_mood gets the mood before the sentence it colors", async () => {
    const messages = await say({ capabilities: ["reply_mood"] });
    const mood = messages.findIndex((m) => m.type === "cue" && m.cue === "mood");
    const sentence = messages.findIndex((m) => m.type === "transcript" && m.role === "assistant");
    expect(messages[mood]).toEqual({ type: "cue", cue: "mood", mood: "happy" });
    expect(sentence).toBeGreaterThan(mood);
  });

  test("a robot that does not declare it never gets one", async () => {
    const messages = await say({});
    expect(messages.some((m) => m.type === "cue" && m.cue === "mood")).toBe(false);
    expect(messages.some((m) => m.type === "transcript" && m.role === "assistant")).toBe(true);
  });
});
