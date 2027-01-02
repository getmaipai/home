// The rig of the voice-to-face gates: a real hub process with the real face models, the real robot voice client, and pictures of somebody
// talking. The face is the public-domain NASA astronaut portrait with an opened mouth painted on; no real family.
import { expect } from "bun:test";
import { copyFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import sharp from "sharp";
import { DETECTOR_FILE, EMBEDDER_FILE, FACE_MODELS } from "./faceClient";
import { FakeStack, wavWithBursts } from "./fakeStack";
import { HomeProcess, pairRobot, type Session } from "./homeProcess";
import { RobotProcess } from "./robotProcess";

const ASTRONAUT = process.env.FACE_PERSON_PNG ?? `${process.env.HOME}/Developer/github.com/getmaipai/home/data-scratch/swap-bench/venv/lib/python3.11/site-packages/skimage/data/astronaut.png`;
export let home: HomeProcess;
export let stack: FakeStack;
export let owner: Session;
let deviceToken = "";
export let robotId = "";
let robot: RobotProcess | undefined;

export async function boot(booted: HomeProcess): Promise<void> {
  stack = new FakeStack(() => "I can see someone.");
  home = booted;
  owner = home.session();
  expect((await owner.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" })).status).toBe(201);
  for (const [key, value] of [["engines.stack.url", stack.url], ["voice.duplex", true], ["home.robots.enabled", true], ["people.learn_at_home", true]] as const) {
    expect((await owner.put("/api/settings", { scope: "household", key, value })).status).toBe(200);
  }
  deviceToken = (await pairRobot(home, owner)).deviceToken;
  const devices = (await (await owner.get("/api/devices")).json()) as { devices?: Array<{ id: string; kind: string }> } | Array<{ id: string; kind: string }>;
  robotId = (Array.isArray(devices) ? devices : devices.devices!).find((d) => d.kind === "robot")!.id;
  expect((await owner.put("/api/settings", { scope: `device:${robotId}`, key: "robot.perception.seen_before", value: true })).status).toBe(200);
  expect((await owner.put("/api/settings", { scope: `device:${robotId}`, key: "robot.answer_when_addressed", value: false })).status).toBe(200); // these tests speak without saying its name
  const dir = join(home.dataDir, "models", "robot-assets");
  mkdirSync(dir, { recursive: true });
  for (const file of [DETECTOR_FILE, EMBEDDER_FILE]) copyFileSync(join(FACE_MODELS, file), join(dir, file));
}

/** The first thing is said SPEAK_AT seconds into the robot's microphone, and the next ones SPEAK_EVERY seconds apart. */
const SPEAK_AT = 4;
const SPEAK_EVERY = 7;
/** How many things the person says in one talk: the introduction, two more, and spares for a machine that hears some in a bunch. */
const SPOKEN = 8;
/** Two things heard at least this far apart are two moments of talking to the hub (its own gap is 4 s). */
const MOMENTS_APART_MS = 5_000;

export async function shutDown(): Promise<void> { robot?.stop(); await stack?.stop(); await home?.destroy(); }

const mouth = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512"><ellipse cx="219" cy="147" rx="15" ry="9" fill="#2a0d0d"/></svg>');
export const shut = async () => new Uint8Array(await sharp(ASTRONAUT).removeAlpha().jpeg({ quality: 90 }).toBuffer());
export const open = async () => new Uint8Array(await sharp(ASTRONAUT).removeAlpha().composite([{ input: mouth }]).jpeg({ quality: 90 }).toBuffer());
export const two = async (frame: Uint8Array) => new Uint8Array(await sharp({ create: { width: 1024, height: 512, channels: 3, background: "#888" } })
  .composite([{ input: Buffer.from(frame), left: 0, top: 0 }, { input: Buffer.from(frame), left: 512, top: 0 }]).jpeg({ quality: 90 }).toBuffer());

/** The person says three things while the robot looks at them and posts these pictures, one after the other, as they talk. A link needs two
 * sightings (rule I12); the third is margin, because a busy machine can miss the pictures of one of them. */
export async function talk(pictures: Uint8Array[]): Promise<void> {
  stack.heard = { text: "My name is Oliver", language: "en", confidence: 0.95 };
  robot = await RobotProcess.start({ homeUrl: home.base, deviceToken, doaAngle: Math.PI / 2, speechAtStart: true, mic: wavWithBursts(SPEAK_AT + SPOKEN * SPEAK_EVERY + 20, Array.from({ length: SPOKEN }, (_, n) => ({ at: SPEAK_AT + n * SPEAK_EVERY, seconds: 1.8, hz: 300 }))) });
  robot.see(pictures[0]!);
  robot.faceAt(0);
  robot.wake();
  // The camera shows the next picture every 300 ms; the robot itself sends them while it hears somebody talking.
  // The words change once the introduction itself has reached the model. The talk ends once the person was heard twice more, far enough
  // apart to be two moments of talking (the hub counts one sighting per moment), and a little longer for the pictures of the last one.
  // Nothing here goes by the clock: on a loaded machine the robot starts many seconds late and the hub hears several lines in a bunch,
  // so a fixed 17 s switched the words before the introduction was heard, and a fixed minute could hold one moment of talking only.
  const requestsBefore = stack.requests().length;
  const reached = (words: string) => stack.requests().slice(requestsBefore).filter((r: any) => JSON.stringify((r.messages ?? []).filter((m: any) => m.role === "user").slice(-1)).includes(words)).length;
  const deadline = Date.now() + 150_000;
  const heardAt: number[] = [];
  let next = 0;
  let enoughAt = 0;
  while (Date.now() < deadline && !(enoughAt && Date.now() - enoughAt > 3_000)) {
    if (reached("My name is Oliver") >= 1) stack.heard = { text: "I like pancakes", language: "en", confidence: 0.95 };
    while (heardAt.length < reached("I like pancakes")) heardAt.push(Date.now());
    if (!enoughAt && heardAt.length >= 2 && heardAt.at(-1)! - heardAt[0]! >= MOMENTS_APART_MS) enoughAt = Date.now();
    robot.see(pictures[next++ % pictures.length]!);
    await Bun.sleep(300);
  }
  expect(reached("My name is Oliver"), "the introduction never reached the model").toBeGreaterThanOrEqual(1);
  expect(enoughAt, "the person was not heard at two separate moments after the introduction").toBeGreaterThan(0);
  robot.stop();
}

/** The robot looks at the person in silence, hears "who is that", and we read what Home told the model it recognized. */
export async function whoIsThat(): Promise<string> {
  await home.restart();                                              // nothing of the last scene or the last sound is left
  const before = stack.requests().length;
  stack.heard = { text: "Who is that in front of you", language: "en", confidence: 0.95 };
  robot = await RobotProcess.start({ homeUrl: home.base, deviceToken, doaAngle: Math.PI / 2, speechAtStart: true, mic: wavWithBursts(SPEAK_AT + 20, [{ at: SPEAK_AT, seconds: 1.8, hz: 300 }]) });
  robot.see(await shut());
  robot.faceAt(0);
  robot.wake();
  // Waits for the question itself, not a fixed time: on a loaded machine the robot and the hub take much longer than the 12 s of sound.
  const asked = () => stack.requests().slice(before).map((r: any) => JSON.stringify(r.messages ?? r)).filter((m) => m.includes("Who is that")).at(-1) ?? "";
  const deadline = Date.now() + 120_000;
  while (!asked() && Date.now() < deadline) await Bun.sleep(250);
  const text = asked();
  robot.stop();
  expect(text, "the question never reached the model").toContain("Who is that");
  return text;
}

/** The person says something to the robot, standing in front of it, as for "forget me". Since the heard-memory rule (2027-01-01) the hub
 * changes what it keeps about people only for a line a live person said: a face has to be where the voice came from. */
export async function say(text: string): Promise<void> {
  stack.heard = { text, language: "en", confidence: 0.95 };
  robot = await RobotProcess.start({ homeUrl: home.base, deviceToken, doaAngle: Math.PI / 2, speechAtStart: true, mic: wavWithBursts(SPEAK_AT + 20, [{ at: SPEAK_AT, seconds: 1.8, hz: 300 }]) });
  robot.see(await shut());
  robot.faceAt(0);
  robot.wake();
  // Waits until the hub has answered what was said (the model was asked and the answer was spoken), not a fixed time.
  const before = stack.requests().length, spokenBefore = stack.spoken.length;
  const answered = () => stack.spoken.length > spokenBefore && stack.requests().slice(before).some((r: any) => JSON.stringify(r.messages ?? r).includes(text));
  for (const until = Date.now() + 120_000; !answered() && Date.now() < until;) await Bun.sleep(250);
  expect(answered(), `"${text}" never reached the hub`).toBe(true);
  await Bun.sleep(1_500);
  robot.stop();
}
