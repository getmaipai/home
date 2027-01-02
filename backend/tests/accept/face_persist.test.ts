// G06: a person's face is enrolled once; the robot sees them in a different picture and Home names them; both the hub and the robot are killed
// and restarted on the same data directory; a third picture of them is still named, and a stranger's picture is not. The hub is a real process
// with the real face models; the robot is the real voice client and body helper with a camera that shows the file the test chooses. Faces are the
// public-domain NASA astronaut portrait (the person) and a public-domain NASA portrait of another man (the stranger); no real family.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { copyFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import sharp from "sharp";
import { DETECTOR_FILE, EMBEDDER_FILE, FACE_MODELS, faceNumbers } from "./faceClient";
import { FakeStack, wavWithBursts } from "./fakeStack";
import { HomeProcess, pairRobot, type Session } from "./homeProcess";
import { RobotProcess } from "./robotProcess";

const ASTRONAUT = process.env.FACE_PERSON_PNG ?? `${process.env.HOME}/Developer/github.com/getmaipai/home/data-scratch/swap-bench/venv/lib/python3.11/site-packages/skimage/data/astronaut.png`;
let home: HomeProcess;
let stack: FakeStack;
let owner: Session;
let deviceToken = "";
let robot: RobotProcess | undefined;
let ownerId = "";

beforeAll(async () => {
  stack = new FakeStack(() => "I can see someone.");
  home = await HomeProcess.boot();
  owner = home.session();
  expect((await owner.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" })).status).toBe(201);
  for (const [key, value] of [["engines.stack.url", stack.url], ["voice.duplex", true], ["home.robots.enabled", true]] as const) {
    expect((await owner.put("/api/settings", { scope: "household", key, value })).status).toBe(200);
  }
  ownerId = ((await (await owner.get("/api/people")).json()) as Array<{ id: string }>)[0]!.id;
  deviceToken = (await pairRobot(home, owner)).deviceToken;
  const robotId = ((await (await owner.get("/api/devices")).json()) as Array<{ id: string; kind: string }>).find((d) => d.kind === "robot")!.id;
  expect((await owner.put("/api/settings", { scope: `device:${robotId}`, key: "robot.answer_when_addressed", value: false })).status).toBe(200); // these tests speak without saying its name
  // The face models are installed the way Home installs them: into its models folder.
  const dir = join(home.dataDir, "models", "robot-assets");
  mkdirSync(dir, { recursive: true });
  for (const file of [DETECTOR_FILE, EMBEDDER_FILE]) copyFileSync(join(FACE_MODELS, file), join(dir, file));
  // Sage enrols their face from one picture.
  const enrolling = await faceNumbers(new Uint8Array(await sharp(ASTRONAUT).jpeg().toBuffer()));
  expect(enrolling, "no face found in the enrolment picture").not.toBeNull();
  const saved = await owner.post("/api/biometric-prints/enrollments", { person_id: ownerId, model_id: "sface-2021dec", samples: [{ embedding: enrolling }] });
  expect(saved.status, await saved.clone().text()).toBe(201);
}, 300_000);

afterAll(async () => { robot?.stop(); await stack?.stop(); await home?.destroy(); });

const person = async (n: number) => new Uint8Array(await (n === 1
  ? sharp(ASTRONAUT).resize(400).modulate({ brightness: 1.15 }).jpeg({ quality: 70 })
  : sharp(ASTRONAUT).extract({ left: 40, top: 0, width: 440, height: 480 }).modulate({ brightness: 0.9 }).jpeg({ quality: 80 })).toBuffer());
const stranger = async () => new Uint8Array(await sharp(`${FACE_MODELS}/stranger.jpg`).jpeg().toBuffer());

/** The question is spoken SPEAK_AT seconds into the robot's microphone. */
const SPEAK_AT = 4;

/** The robot looks at this picture, hears "who is that", and we read what Home told the model it recognized. */
async function lookAndAsk(picture: Uint8Array): Promise<string> {
  const before = stack.requests().length;
  stack.heard = { text: "Who is that in front of you", language: "en", confidence: 0.95 };
  robot = await RobotProcess.start({ homeUrl: home.base, deviceToken, doaAngle: Math.PI / 2, speechAtStart: true, mic: wavWithBursts(SPEAK_AT + 20, [{ at: SPEAK_AT, seconds: 1.8, hz: 300 }]) });
  robot.see(picture);
  robot.faceAt(0);
  robot.wake();
  const asked = () => stack.requests().slice(before).map((r: any) => JSON.stringify(r.messages ?? r)).filter((m) => m.includes("Who is that") && !m.includes("You name conversations")).at(-1) ?? ""; // the chat title request quotes the question too, and arrives later
  // Waits for the question itself, not a fixed time: on a loaded machine the robot can take minutes to get it to the model.
  for (const until = Date.now() + 180_000; !asked() && Date.now() < until;) await Bun.sleep(250);
  const text = asked();
  robot.stop();
  expect(text, "the question never reached the model").toContain("Who is that");
  return text;
}

test("a face is named, still named after both processes restart, and a stranger is not", async () => {
  const first = await lookAndAsk(await person(1));
  expect(first, "a different picture of Sage was not recognized").toMatch(/Recognized from enrolled faces: Sage/);

  await home.restart();                                              // the robot was stopped above; now the hub too
  const again = await lookAndAsk(await person(2));
  expect(again, "after the restart a third picture of Sage was not recognized").toMatch(/Recognized from enrolled faces: Sage/);

  await home.restart();                                              // what Home remembered of the last scene lasts 90 seconds; start clean
  const other = await lookAndAsk(await stranger());
  expect(other, "a stranger was named Sage").not.toMatch(/Recognized from enrolled faces: Sage/);
}, 900_000);

test("PERCEPT-L2: a second named face is called by its own name, and neither is called by the other's", async () => {
  const made = await owner.post("/api/people", { displayName: "Juniper", role: "adult", secret: "correcthorse" });
  expect(made.status, await made.clone().text()).toBe(201);
  const enrolling = await faceNumbers(await stranger());
  expect(enrolling, "no face found in the second enrolment picture").not.toBeNull();
  const saved = await owner.post("/api/biometric-prints/enrollments", { person_id: ((await made.json()) as { id: string }).id, model_id: "sface-2021dec", samples: [{ embedding: enrolling }] });
  expect(saved.status, await saved.clone().text()).toBe(201);
  const recognized = (text: string) => /Recognized from enrolled faces: ([^.\\"]*)/.exec(text)?.[1] ?? "";
  await home.restart();                                              // nothing of an earlier scene is left
  const other = recognized(await lookAndAsk(new Uint8Array(await sharp(`${FACE_MODELS}/stranger.jpg`).modulate({ brightness: 1.1 }).jpeg({ quality: 75 }).toBuffer())));
  expect(other, "the second named face was not recognized").toContain("Juniper");
  expect(other).not.toContain("Sage");
  await home.restart();
  const first = recognized(await lookAndAsk(await person(1)));
  expect(first, "the first named face was not recognized").toContain("Sage");
  expect(first).not.toContain("Juniper");
}, 900_000);
