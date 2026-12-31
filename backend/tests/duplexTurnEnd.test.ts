// Turn taking on the robot voice wire: the real transcriber and session against a scripted Stack.
import { afterEach, beforeEach, expect, test } from "bun:test";
import { makeTranscriber } from "@/lib/duplexSpeech";
import { __resetSileroLoaderForTests, __setSileroLoaderForTests } from "@/lib/sttSession";
import { __resetStackEngineForTests, __setStackClientForTests } from "@/lib/stackEngine";
import { setHouseholdSettingValue } from "@/lib/settings";
import type { TranscriptEvent } from "@/lib/duplexSession";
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
