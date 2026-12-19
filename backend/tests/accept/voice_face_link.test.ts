// PERCEPT-50 and PERCEPT-58: a person met by voice whose mouth is seen moving while they speak twice is named by their face afterwards, also
// after the hub restarts. A still mouth, or two faces, names nobody. The hub is a real process with the real face models; the robot is the
// real voice client; and the robot sends the pictures of somebody talking itself. The face is the public-domain NASA astronaut
// portrait with an opened mouth painted on; no real family.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { copyFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import sharp from "sharp";
import { DETECTOR_FILE, EMBEDDER_FILE, FACE_MODELS } from "./faceClient";
import { FakeStack, wavWithBursts } from "./fakeStack";
import { HomeProcess, pairRobot, type Session } from "./homeProcess";
import { RobotProcess } from "./robotProcess";

const ASTRONAUT = process.env.FACE_PERSON_PNG ?? `${process.env.HOME}/Developer/github.com/getmaipai/home/data-scratch/swap-bench/venv/lib/python3.11/site-packages/skimage/data/astronaut.png`;
let home: HomeProcess;
let stack: FakeStack;
let owner: Session;
let deviceToken = "";
let robot: RobotProcess | undefined;

beforeAll(async () => {
  stack = new FakeStack(() => "I can see someone.");
  home = await HomeProcess.boot();
  owner = home.session();
  expect((await owner.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" })).status).toBe(201);
  for (const [key, value] of [["engines.stack.url", stack.url], ["voice.duplex", true], ["home.robots.enabled", true], ["people.learn_at_home", true]] as const) {
    expect((await owner.put("/api/settings", { scope: "household", key, value })).status).toBe(200);
  }
  deviceToken = (await pairRobot(home, owner)).deviceToken;
  const devices = (await (await owner.get("/api/devices")).json()) as { devices?: Array<{ id: string; kind: string }> } | Array<{ id: string; kind: string }>;
  const robotId = (Array.isArray(devices) ? devices : devices.devices!).find((d) => d.kind === "robot")!.id;
  expect((await owner.put("/api/settings", { scope: `device:${robotId}`, key: "robot.perception.seen_before", value: true })).status).toBe(200);
  const dir = join(home.dataDir, "models", "robot-assets");
  mkdirSync(dir, { recursive: true });
  for (const file of [DETECTOR_FILE, EMBEDDER_FILE]) copyFileSync(join(FACE_MODELS, file), join(dir, file));
}, 300_000);

afterAll(async () => { robot?.stop(); await stack?.stop(); await home?.destroy(); });

const mouth = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512"><ellipse cx="219" cy="147" rx="15" ry="9" fill="#2a0d0d"/></svg>');
const shut = async () => new Uint8Array(await sharp(ASTRONAUT).removeAlpha().jpeg({ quality: 90 }).toBuffer());
const open = async () => new Uint8Array(await sharp(ASTRONAUT).removeAlpha().composite([{ input: mouth }]).jpeg({ quality: 90 }).toBuffer());
const two = async (frame: Uint8Array) => new Uint8Array(await sharp({ create: { width: 1024, height: 512, channels: 3, background: "#888" } })
  .composite([{ input: Buffer.from(frame), left: 0, top: 0 }, { input: Buffer.from(frame), left: 512, top: 0 }]).jpeg({ quality: 90 }).toBuffer());

/** The person says two things while the robot looks at them and posts these pictures, one after the other, as they talk. */
async function talk(pictures: Uint8Array[]): Promise<void> {
  stack.heard = { text: "My name is Oliver", language: "en", confidence: 0.95 };
  robot = await RobotProcess.start({ homeUrl: home.base, deviceToken, doaAngle: Math.PI / 2, speechAtStart: true, mic: wavWithBursts(40, [{ at: 12, seconds: 1.8, hz: 300 }, { at: 22, seconds: 1.8, hz: 300 }]) });
  robot.see(pictures[0]!);
  robot.faceAt(0);
  robot.wake();
  // The camera shows the next picture every 300 ms; the robot itself sends them while it hears somebody talking.
  const started = Date.now();
  let next = 0;
  while (Date.now() - started < 32_000) {
    if (Date.now() - started > 17_000) stack.heard = { text: "I like pancakes", language: "en", confidence: 0.95 };
    robot.see(pictures[next++ % pictures.length]!);
    await Bun.sleep(300);
  }
  robot.stop();
}

/** The robot looks at the person in silence, hears "who is that", and we read what Home told the model it recognized. */
async function whoIsThat(): Promise<string> {
  await home.restart();                                              // nothing of the last scene or the last sound is left
  const before = stack.requests().length;
  stack.heard = { text: "Who is that in front of you", language: "en", confidence: 0.95 };
  robot = await RobotProcess.start({ homeUrl: home.base, deviceToken, doaAngle: Math.PI / 2, speechAtStart: true, mic: wavWithBursts(40, [{ at: 12, seconds: 1.8, hz: 300 }]) });
  robot.see(await shut());
  robot.faceAt(0);
  robot.wake();
  await Bun.sleep(30_000);
  const text = stack.requests().slice(before).map((r: any) => JSON.stringify(r.messages ?? r)).filter((m) => m.includes("Who is that")).at(-1) ?? "";
  robot.stop();
  expect(text, "the question never reached the model").toContain("Who is that");
  return text;
}

test("a still mouth and two faces name nobody; a face seen speaking twice is named, also after a restart", async () => {
  await talk([await shut()]);
  expect(await whoIsThat(), "a still face was named from a voice").not.toMatch(/Recognized from enrolled faces: Oliver/);
  await talk([await two(await shut()), await two(await open())]);
  expect(await whoIsThat(), "one of two faces was named from a voice").not.toMatch(/Recognized from enrolled faces: Oliver/);
  await talk([await shut(), await open()]);
  expect(await whoIsThat(), "the face seen speaking was not named").toMatch(/Recognized from enrolled faces: Oliver/);
  // "Forget me", said in that voice, takes the face with it.
  stack.heard = { text: "Forget me", language: "en", confidence: 0.95 };
  robot = await RobotProcess.start({ homeUrl: home.base, deviceToken, doaAngle: Math.PI / 2, speechAtStart: true, mic: wavWithBursts(40, [{ at: 12, seconds: 1.8, hz: 300 }]) });
  robot.wake();
  await Bun.sleep(26_000);
  robot.stop();
  expect(await whoIsThat(), "a forgotten person was still named by their face").not.toMatch(/Recognized from enrolled faces: Oliver/);
}, 900_000);
