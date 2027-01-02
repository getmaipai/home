// SOFT-WORD-01 (real session path); harness copied from robotOverheardWire.test.ts. OVERHEARD-01 wire: `{"type":"overheard","started_ms_ago":N,"ended_ms_ago":N}` then the clip as ordinary microphone frames, before live audio.
// Home takes (started - ended) ms of 16 kHz audio as the clip, treats it as the first utterance, and leaves every gate in place.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { people } from "@/db/schema";
import { settingsValues } from "@/db/schema";
import { clearAttentionStates } from "@/lib/attentiveListening";
import { makeAddressedGate } from "@/lib/robotAddressedGate";
import { __resetSettingsCacheForTests } from "@/lib/settings";
import { issueDeviceToken } from "@/lib/deviceTokens";
import { makeDuplexDeps } from "@/lib/duplexDeps";
import type { TranscriptEvent } from "@/lib/duplexSession";
import type { AddressedJudge } from "@/lib/robotAddressed";
import { setValue } from "@/lib/settings";
import { __setStackClientForTests } from "@/lib/stackEngine";
import { createDuplexSocket } from "@/routes/voiceDuplex";
import { ROBOT_ADDRESSED_KEY } from "@/settings/robotAddressedKeys";
import { evidenceSamples } from "./fixtures/robotAddressedScript";
import { TestClient } from "./client";
import { resetDb } from "./reset-db";

beforeEach(() => {
  resetDb();
  __setStackClientForTests({ speakerEmbedding: async () => { throw new Error("no engine in this test"); } } as never);
});
afterEach(() => __setStackClientForTests(null));

const FRAME = 640; // 20 ms of 16 kHz s16le
const judgeSays = (could: "yes" | "no" | "unsure", nameUse: "to" | "about" | "none" = "to"): AddressedJudge => async () => ({ style: "conversation", could_be_for_me: could, name_use: nameUse });

const WAKE = "robot.wake.soft_word";
const LEVEL = "robot.wake.soft_word_sensitivity";

/** A sleeping robot that heard its name: hello with woke soft_word, then the overheard clip. */
async function softWake(options: { text: string; judge?: AddressedJudge; settings?: [string, unknown][]; face?: boolean; on?: boolean; then?: string }) {
  await new TestClient().post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  const actor = db.select().from(people).where(eq(people.displayName, "Sage")).get()!;
  const robot = issueDeviceToken(actor.id, "robot", "Reachy");
  expect(setValue(actor, `device:${robot.deviceId}`, ROBOT_ADDRESSED_KEY, true).ok).toBe(true);
  expect(setValue(actor, `device:${robot.deviceId}`, WAKE, options.on ?? true).ok).toBe(true);
  for (const [key, value] of options.settings ?? []) expect(setValue(actor, `device:${robot.deviceId}`, key, value as never).ok).toBe(true);
  const turns: string[] = [];
  const runTurn = (async (_actor: unknown, _surface: unknown, text: string) => {
    turns.push(text);
    return { ok: true, kind: "immediate", value: { conversation_id: "c1", reply: { text: "Sure." } } };
  }) as never;
  const deps = makeDuplexDeps(actor, runTurn, robot.deviceId, undefined, { judge: options.judge ?? judgeSays("yes") });
  let fed = 0;
  let next: TranscriptEvent[] = [];
  deps.transcribe = { push: () => { fed += 1; return next.splice(0); } };
  deps.synthesize = () => new Int16Array(9600);
  let wokeCalls = 0;
  const realWoke = deps.woke;
  deps.woke = () => { wokeCalls += 1; realWoke?.(); };
  const sent: unknown[] = [];
  const socket = createDuplexSocket(deps, { send: (data) => sent.push(data) });
  socket.message(JSON.stringify({ type: "hello", endpoint: "local", device: "Reachy", woke: "soft_word" }));
  if (options.face) for (const sample of evidenceSamples("face")) socket.message(JSON.stringify({ type: "evidence", source: sample }));
  socket.message(JSON.stringify({ type: "overheard", started_ms_ago: 3000, ended_ms_ago: 1000 }));
  next = [{ type: "final", text: options.text }];
  for (let i = 0; i < 100; i += 1) socket.message(new ArrayBuffer(FRAME));
  if (options.then) {
    // A second clip with no new hello: it is a look wake's clip, not a soft word's (the flag is spent by the first).
    for (let i = 0; i < 30; i += 1) { socket.tick(); await new Promise((resolve) => setTimeout(resolve, 10)); }
    next = [{ type: "final", text: options.then }];
    socket.message(JSON.stringify({ type: "overheard", started_ms_ago: 3000, ended_ms_ago: 1000 }));
    for (let i = 0; i < 100; i += 1) socket.message(new ArrayBuffer(FRAME));
  }
  for (let i = 0; i < 60; i += 1) { socket.tick(); await new Promise((resolve) => setTimeout(resolve, 10)); }
  socket.close();
  const cues = sent.filter((m) => typeof m === "string" && m.includes('"cue"')).map((m) => JSON.parse(m as string).cue as string);
  return { turns, fed, cues, wokeCalls };
}

describe("soft wake word on the two-way socket", () => {
  test("addressed by name: answers what was said, and a soft wake is not a wake word", async () => {
    const result = await softWake({ text: "Reachy, what time is it?", face: true });
    expect(result.turns).toEqual(["Reachy, what time is it?"]);
    expect(result.wokeCalls).toBe(0);
    expect(result.cues).not.toContain("relax");
  });

  test("mentioned, not addressed: no turn, and the robot is told to relax", async () => {
    const result = await softWake({ text: "I told you about Reachy yesterday.", face: true });
    expect(result.turns).toEqual([]);
    expect(result.cues).toEqual(["relax"]);
  });

  test("no name in the words: dropped even when the judge would say yes", async () => {
    const result = await softWake({ text: "What time is it?", face: true, judge: judgeSays("yes", "none") });
    expect(result.turns).toEqual([]);
    expect(result.cues).toEqual(["relax"]);
  });

  test("robot.wake.soft_word off: always a drop, the clip never reaches the transcriber", async () => {
    const result = await softWake({ text: "Reachy, what time is it?", face: true, on: false });
    expect(result.turns).toEqual([]);
    expect(result.fed).toBe(0);
    expect(result.cues).toEqual(["relax"]);
  });

  test("the soft word flag is spent by its clip: a later clip on the same socket is a look wake's", async () => {
    const result = await softWake({ text: "I told you about Reachy yesterday.", face: true, then: "Is it supposed to rain tomorrow?" });
    // As a soft word's clip it would carry no name and be dropped with a relax; as a look wake's it is judged on its words and the robot asks.
    expect(result.cues).toEqual(["relax", "offer"]);
  });

  test("a voice nobody matched, with nobody seen at it, that calls the robot by name is answered (owner, 2027-01-02)", async () => {
    const result = await softWake({ text: "Reachy, what time is it?" });
    expect(result.turns).toEqual(["Reachy, what time is it?"]);
  });

  test("the same voice with a face seen at it is answered", async () => {
    const result = await softWake({ text: "Reachy, what time is it?", face: true });
    expect(result.turns).toEqual(["Reachy, what time is it?"]);
  });
});

describe("soft wake word judgement and sensitivity", () => {
  const DEVICE = "soft-word-gate-robot";
  const adult = { secondsBeforeLook: 2, speakerKnown: true, speakerAdult: true, woke: "soft_word" as const };
  const child = { secondsBeforeLook: 2, speakerKnown: true, speakerAdult: false, woke: "soft_word" as const };
  const gate = (judge: AddressedJudge) => makeAddressedGate({ deviceId: DEVICE, names: () => ["Reachy"], judge, now: () => 1_000_000, log: () => undefined, judgeTimeoutMs: 200, personId: "p" });
  const put = (key: string, value: unknown) => {
    const text = JSON.stringify(value);
    db.insert(settingsValues).values({ scope: `device:${DEVICE}`, key, value: text, setBy: null, hlc: "20261224T00000000000Z-test", source: "user", updatedAt: new Date().toISOString() })
      .onConflictDoUpdate({ target: [settingsValues.scope, settingsValues.key], set: { value: text } }).run();
    __resetSettingsCacheForTests();
  };
  beforeEach(() => { clearAttentionStates(); db.delete(settingsValues).where(eq(settingsValues.scope, `device:${DEVICE}`)).run(); put(ROBOT_ADDRESSED_KEY, true); put(WAKE, true); });
  afterEach(() => { clearAttentionStates(); db.delete(settingsValues).where(eq(settingsValues.scope, `device:${DEVICE}`)).run(); __resetSettingsCacheForTests(); });

  test("setting off drops even a clear address", async () => {
    put(WAKE, false);
    expect((await gate(judgeSays("yes")).decide({ text: "Reachy, what time is it?", overheard: adult }))?.verdict).toBe("ignore");
  });

  test("a child, teen or unmatched voice with nobody seen at it is answered when it calls the robot by name, and dropped on an unsure use", async () => {
    const unknown = { secondsBeforeLook: 2, speakerKnown: false, speakerAdult: false, woke: "soft_word" as const };
    for (const overheard of [child, unknown]) {
      expect((await gate(judgeSays("yes")).decide({ text: "Reachy, what time is it?", overheard }))?.verdict).toBe("answer");
      expect((await gate(judgeSays("yes")).decide({ text: "I wonder if Reachy can hear us over the forecast", overheard }))?.verdict).toBe("ignore");
    }
  });

  test("sensitivity sets how sure the judge must be for a name the rules cannot place", async () => {
    // "Reachy is that right": the rules call the name use unsure, so the judge decides.
    const text = "Reachy is that right";
    const verdicts: Record<string, string | undefined> = {};
    for (const level of ["low", "medium", "high"]) {
      put(LEVEL, level);
      verdicts[level] = (await gate(judgeSays("unsure", "to")).decide({ text, overheard: adult }))?.verdict;
    }
    expect(verdicts).toEqual({ low: "ignore", medium: "answer", high: "answer" });
    put(LEVEL, "high");
    expect((await gate(judgeSays("no", "to")).decide({ text, overheard: adult }))?.verdict).toBe("answer");
    expect((await gate(judgeSays("yes", "about")).decide({ text, overheard: adult }))?.verdict).toBe("ignore");
    expect((await gate(async () => null).decide({ text, overheard: adult }))?.verdict).toBe("ignore");
  });
});
