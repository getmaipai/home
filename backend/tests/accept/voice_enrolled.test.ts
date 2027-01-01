// PERCEPT-48: an adult who enrolled their voice and opted in is named when they speak to the robot; another voice is not. The hub is a real
// process; the robot is a paired device on the voice socket; the stand-in Stack turns a voice into its pitch. The model is told who is speaking.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { FakeStack } from "./fakeStack";
import { HomeProcess, VoiceSocket, pairRobot, type Session } from "./homeProcess";

let home: HomeProcess;
let stack: FakeStack;
let owner: Session;
let robot: VoiceSocket;
let marlow: Session;
let marlowId = "";

/** Two seconds of a steady tone as a 16 kHz mono WAV: the voice the stand-in Stack reads as one pitch. */
function tone(hz: number, seconds = 2): Blob {
  const n = Math.round(16000 * seconds);
  const buf = new ArrayBuffer(44 + n * 2);
  const v = new DataView(buf);
  const text = (at: number, s: string) => { for (let i = 0; i < s.length; i++) v.setUint8(at + i, s.charCodeAt(i)); };
  text(0, "RIFF"); v.setUint32(4, 36 + n * 2, true); text(8, "WAVEfmt "); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, 16000, true); v.setUint32(28, 32000, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true); text(36, "data"); v.setUint32(40, n * 2, true);
  for (let i = 0; i < n; i++) v.setInt16(44 + i * 2, Math.round(9000 * Math.sin((2 * Math.PI * hz * i) / 16000)), true);
  return new Blob([buf], { type: "audio/wav" });
}

beforeAll(async () => {
  stack = new FakeStack(() => "Of course.");
  home = await HomeProcess.boot();
  owner = home.session();
  expect((await owner.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" })).status).toBe(201);
  for (const [key, value] of [["engines.stack.url", stack.url], ["voice.duplex", true], ["home.robots.enabled", true]] as const) {
    expect((await owner.put("/api/settings", { scope: "household", key, value })).status).toBe(200);
  }
  const made = await owner.post("/api/people", { displayName: "Marlow", role: "adult", secret: "correcthorse" });
  expect(made.status, await made.clone().text()).toBe(201);
  marlowId = ((await made.json()) as { id: string }).id;
  marlow = home.session();
  expect((await marlow.post("/api/auth/verify-secret", { personId: marlowId, secret: "correcthorse" })).status).toBe(200);
  const optIn = await marlow.put("/api/settings", { scope: `person:${marlowId}`, key: "person.voice.match", value: true });
  expect(optIn.status, await optIn.clone().text()).toBe(200);
  // FIX-11: a voice is named only when the person's voice print enrollment is exactly on as well as their opt-in to matching.
  const enrollOn = await marlow.put("/api/settings", { scope: `person:${marlowId}`, key: "person.voice_print.enrollment", value: true });
  expect(enrollOn.status, await enrollOn.clone().text()).toBe(200);
  const form = new FormData();
  form.set("person_id", marlowId);
  form.set("audio", tone(500), "voice.wav");
  const enrolled = await fetch(new URL("/api/voice-prints/enroll", home.base), { method: "POST", headers: { cookie: marlow.cookieHeader() }, body: form });
  expect(enrolled.status, await enrolled.clone().text()).toBeLessThan(300);
  robot = await VoiceSocket.open(home, (await pairRobot(home, owner)).cookie);
}, 180_000);

afterAll(async () => { robot?.close(); await stack?.stop(); await home?.destroy(); });

async function say(text: string, hz: number): Promise<string> {
  const before = stack.requests().length;
  stack.heard = { text, language: "en", confidence: 0.95 };
  await robot.say(1.6, 1.4, hz);
  await Bun.sleep(4000);
  const asked = stack.requests().slice(before).map((r: any) => (r.messages ?? []) as Array<{ role: string; content: unknown }>)
    .map((m) => m.filter((x) => x.role === "user").at(-1)).filter((m) => m && JSON.stringify(m.content).includes(text) && JSON.stringify(m.content).includes("Context for this turn"));
  return asked.length ? JSON.stringify(asked.at(-1)!.content) : ""; // the last: an early speculative request, built before the voice was matched, can come first and is discarded
}

test("an enrolled, opted-in voice is named by the robot's hub, and another voice is not (plan P45)", async () => {
  const mine = await say("Hey Reachy, what should I cook tonight", 500);
  expect(mine.length, "the model never got the line").toBeGreaterThan(0);
  expect(mine, "the model was not told Marlow was speaking: " + mine.slice(0, 600)).toMatch(/Marlow/);
  const other = await say("Hey Reachy, what is a good dinner for friends", 800);
  expect(other.length, "no model request for the other voice").toBeGreaterThan(0);
  expect(other, "another voice was called Marlow").not.toMatch(/Marlow/);
}, 300_000);
