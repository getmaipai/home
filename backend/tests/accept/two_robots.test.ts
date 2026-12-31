// Two paired robots in one home hear the same line. The hub is a real process; both robots are on the voice socket. One of them answers.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { FakeStack } from "./fakeStack";
import { HomeProcess, VoiceSocket, pairRobot, type Session } from "./homeProcess";

let home: HomeProcess;
let stack: FakeStack;
let owner: Session;
let first: VoiceSocket;
let second: VoiceSocket;

beforeAll(async () => {
  stack = new FakeStack(() => "Of course.");
  home = await HomeProcess.boot();
  owner = home.session();
  expect((await owner.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" })).status).toBe(201);
  for (const [key, value] of [["engines.stack.url", stack.url], ["voice.duplex", true], ["home.robots.enabled", true]] as const) {
    expect((await owner.put("/api/settings", { scope: "household", key, value })).status).toBe(200);
  }
  first = await VoiceSocket.open(home, (await pairRobot(home, owner, "Reachy")).cookie);
  second = await VoiceSocket.open(home, (await pairRobot(home, owner, "Reachy two")).cookie);
}, 180_000);

afterAll(async () => { first?.close(); second?.close(); await stack?.stop(); await home?.destroy(); });

const replies = (robot: VoiceSocket, from: number): number => robot.events.slice(from).filter((e) => e.includes('"role":"assistant"')).length;

test("two robots that hear the same words give one reply (plan P69)", async () => {
  stack.heard = { text: "Hey Reachy, what should I cook tonight", language: "en", confidence: 0.95 };
  const a = first.events.length, b = second.events.length;
  await Promise.all([first.say(1.6), second.say(1.6)]);
  await Bun.sleep(5000);
  expect([replies(first, a) > 0, replies(second, b) > 0].filter(Boolean)).toHaveLength(1);
}, 120_000);
