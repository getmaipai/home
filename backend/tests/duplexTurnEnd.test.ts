// Turn taking on the robot voice wire: the real transcriber and session against a scripted Stack.
import { afterEach, beforeEach, expect, test } from "bun:test";
import { makeTranscriber } from "@/lib/duplexSpeech";
import { makeDuplexDeps } from "@/lib/duplexDeps";
import { __resetLearnedWaitForTests } from "@/lib/learnedWait";
import { __resetSileroLoaderForTests, __setSileroLoaderForTests } from "@/lib/sttSession";
import { __resetStackEngineForTests, __setStackClientForTests } from "@/lib/stackEngine";
import { setHouseholdSettingValue } from "@/lib/settings";
import { createDuplexSession, type DuplexDeps, type DuplexMessage, type TranscriptEvent } from "@/lib/duplexSession";
import { startStackFixture, type StackFixture } from "./stackFixture";

let fixture: StackFixture;
let complete = false;
let words = "I would like";

beforeEach(() => {
  complete = false;
  words = "I would like";
  fixture = startStackFixture({
    "*": async (req) => new URL(req.url).pathname === "/v1/audio/endpoint"
      ? Response.json({ complete, probability: complete ? 0.9 : 0.1 })
      : Response.json({ text: words }),
  });
  __setStackClientForTests(fixture.client);
  __setSileroLoaderForTests(async () => null);
  setHouseholdSettingValue("stack.engines.stt.smart_turn", true);
});
afterEach(() => {
  fixture.stop();
  __resetStackEngineForTests();
  __resetSileroLoaderForTests();
  setHouseholdSettingValue("stack.engines.stt.smart_turn", false);
});

const loud = Int16Array.from({ length: 1600 }, (_, i) => Math.round(9000 * Math.sin(i / 7)));
const quiet = new Int16Array(1600);

/** Pushes `seconds` of audio in 0.1 s frames, letting the Stack calls settle between frames. */
async function feed(t: ReturnType<typeof makeTranscriber>, frame: Int16Array, seconds: number): Promise<TranscriptEvent[]> {
  const out: TranscriptEvent[] = [];
  for (let i = 0; i < Math.round(seconds * 10); i++) {
    out.push(...t.push(frame));
    await Bun.sleep(12);
  }
  await Bun.sleep(60);
  out.push(...t.push(new Int16Array(0)));
  return out;
}

test("an unfinished pause keeps the robot turn open past one second (plan P11)", async () => {
  const t = makeTranscriber();
  await feed(t, loud, 2);
  const events = await feed(t, quiet, 1);
  expect(events.some((e) => e.type === "final")).toBe(false);
  t.close();
});

test("a pause the model calls finished ends the turn (plan P11)", async () => {
  complete = true;
  const t = makeTranscriber();
  await feed(t, loud, 2);
  const events = await feed(t, quiet, 0.8);
  expect(events.some((e) => e.type === "final")).toBe(true);
  t.close();
});

/** The socket side: the real session over the real transcriber. */
async function cuesFor(goOn: boolean): Promise<unknown[]> {
  const sent: DuplexMessage[] = [];
  const transcribe = makeTranscriber();
  const session = createDuplexSession({ transcribe, now: () => Date.now() / 1000 } as unknown as DuplexDeps, (m) => sent.push(m));
  session.setGoOnCue(goOn);
  for (const [frame, n] of [[loud, 20], [quiet, 10]] as const) {
    for (let i = 0; i < n; i++) { session.audio(frame); await Bun.sleep(12); }
  }
  await Bun.sleep(60);
  session.audio(quiet);
  session.close();
  return sent.filter((m) => !(m instanceof Uint8Array) && m.type === "cue");
}

test("an unfinished pause sends one silent go-on cue (plan P12)", async () => {
  expect(await cuesFor(true)).toEqual([{ type: "cue", cue: "go_on" }]);
});

test("a robot that did not declare the go-on cue is sent none (plan P12)", async () => {
  expect(await cuesFor(false)).toEqual([]);
});

/** The transcriber the robot session really gets, for a person nobody has learned anything about yet. */
async function robotTranscriber(personId: string) {
  setHouseholdSettingValue("stack.engines.stt.smart_turn", false);
  return makeDuplexDeps({ id: personId, role: "adult" } as never).transcribe as ReturnType<typeof makeTranscriber>;
}

async function utterUntilFinal(t: ReturnType<typeof makeTranscriber>): Promise<void> {
  await feed(t, loud, 0.5);
  for (let i = 0; i < 30; i++) if ((await feed(t, quiet, 0.1)).some((e) => e.type === "final")) return;
  throw new Error("the turn never ended");
}

test("after early cut-ins the robot waits longer for that person (plan P14)", async () => {
  __resetLearnedWaitForTests();
  const fresh = await robotTranscriber("person-first");
  await feed(fresh, loud, 0.5);
  expect((await feed(fresh, quiet, 1)).some((e) => e.type === "final")).toBe(true);
  fresh.close();

  __resetLearnedWaitForTests();
  const t = await robotTranscriber("person-cut-in");
  for (let i = 0; i < 4; i++) await utterUntilFinal(t);
  await feed(t, loud, 0.5);
  expect((await feed(t, quiet, 1)).some((e) => e.type === "final")).toBe(false);
  t.close();
}, 30_000);

test("the silence timeout stretches for a speaker who pauses long mid-sentence (plan P15)", async () => {
  __resetLearnedWaitForTests();
  const t = await robotTranscriber("person-slow");
  await feed(t, loud, 0.5);
  for (let i = 0; i < 2; i++) {
    await feed(t, quiet, 0.7);
    await feed(t, loud, 0.5);
  }
  for (let i = 0; i < 30; i++) if ((await feed(t, quiet, 0.1)).some((e) => e.type === "final")) break;
  await feed(t, loud, 0.5);
  expect((await feed(t, quiet, 0.8)).some((e) => e.type === "final")).toBe(false);
  t.close();
}, 30_000);

test("a child keeps the turn through a one second pause (plan P42)", async () => {
  __resetLearnedWaitForTests();
  setHouseholdSettingValue("stack.engines.stt.smart_turn", false);
  words = "I want the blue one.";
  const child = makeDuplexDeps({ id: "person-bruno", role: "child" } as never).transcribe as ReturnType<typeof makeTranscriber>;
  await feed(child, loud, 0.5);
  expect((await feed(child, quiet, 1)).some((e) => e.type === "final")).toBe(false);
  expect((await feed(child, quiet, 0.5)).some((e) => e.type === "final")).toBe(true);
  child.close();
});
