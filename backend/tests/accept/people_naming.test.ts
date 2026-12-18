// PERCEPT-51: a person is named by speaking, corrected by speaking, and forgotten by speaking. The hub is a real process; the robot is a paired
// device on the voice socket; the stand-in Stack turns a voice into its pitch. What the hub knows is read back over its own people list.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { FakeStack } from "./fakeStack";
import { HomeProcess, VoiceSocket, pairRobot, type Session } from "./homeProcess";

let home: HomeProcess;
let stack: FakeStack;
let owner: Session;
let robot: VoiceSocket;

beforeAll(async () => {
  stack = new FakeStack(() => "Of course.");
  home = await HomeProcess.boot();
  owner = home.session();
  expect((await owner.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" })).status).toBe(201);
  for (const [key, value] of [["engines.stack.url", stack.url], ["voice.duplex", true], ["home.robots.enabled", true], ["people.learn_at_home", true]] as const) {
    expect((await owner.put("/api/settings", { scope: "household", key, value })).status).toBe(200);
  }
  robot = await VoiceSocket.open(home, (await pairRobot(home, owner)).cookie);
}, 180_000);

afterAll(async () => { robot?.close(); await stack?.stop(); await home?.destroy(); });

async function say(text: string, hz: number): Promise<void> {
  stack.heard = { text, language: "en", confidence: 0.95 };
  await robot.say(1.6, 1.4, hz);
  await Bun.sleep(4000);
}
async function names(): Promise<string[]> {
  const body = (await (await owner.get("/api/people")).json()) as { people?: Array<{ display_name?: string }> } | Array<{ display_name?: string }>;
  return (Array.isArray(body) ? body : body.people ?? []).map((p) => String(p.display_name));
}

test("a name heard is learned, a correction in the same voice replaces it, and \"forget me\" drops the person", async () => {
  await say("My name is Nova", 500);
  expect(await names(), "Nova was never learned").toContain("Nova");

  await say("No, my name is Nora", 500);
  const corrected = await names();
  expect(corrected, "the correction was not learned").toContain("Nora");
  expect(corrected, "the old name was kept beside the corrected one").not.toContain("Nova");

  await say("Forget me", 500);
  const after = await names();
  expect(after, "the person was not forgotten").not.toContain("Nora");
  expect(after, "forgetting removed someone else").toContain("Sage");
}, 300_000);
