// G07: "my name is Nova", then a later utterance in the same voice is attributed to Nova; a different voice is not. Attribution is for
// addressing (the model is told who is speaking), memory (what Nova says about herself is kept as hers) and nothing else: it never widens what the
// speaker may do. The hub is a real process; the robot is a paired device on the voice socket; the stand-in Stack turns a voice into its pitch.
import { Database } from "bun:sqlite";
import { mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, expect, test } from "bun:test";
import { FakeStack } from "./fakeStack";
import { HomeProcess, VoiceSocket, pairRobot, type Session } from "./homeProcess";

let home: HomeProcess;
let stack: FakeStack;
let owner: Session;
let robot: VoiceSocket;
let robotCookie = "";

beforeAll(async () => {
  stack = new FakeStack(() => "Of course.");
  home = await HomeProcess.boot();
  // The voices here are pure tones, which only the loudness VAD hears as speech; the neural VAD (Silero) rightly ignores them. A new hub has no
  // Silero model and downloads it in the background, so a restarted hub would load it and stop hearing the tones. A model file that cannot be
  // loaded keeps every start of this hub on the loudness VAD, with no download.
  mkdirSync(join(home.dataDir, "voice", "stt"), { recursive: true });
  writeFileSync(join(home.dataDir, "voice", "stt", "silero_vad.onnx"), "not a model: this test uses the loudness VAD");
  owner = home.session();
  expect((await owner.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" })).status).toBe(201);
  for (const [key, value] of [["engines.stack.url", stack.url], ["voice.duplex", true], ["home.robots.enabled", true], ["people.learn_at_home", true]] as const) {
    expect((await owner.put("/api/settings", { scope: "household", key, value })).status).toBe(200);
  }
  robotCookie = (await pairRobot(home, owner)).cookie;
  robot = await VoiceSocket.open(home, robotCookie);
}, 180_000);

afterAll(async () => { robot?.close(); await stack?.stop(); await home?.destroy(); });

/** One utterance at a pitch; returns what the model was sent for it. */
async function say(text: string, hz: number): Promise<string> {
  const before = stack.requests().length;
  stack.heard = { text, language: "en", confidence: 0.95 };
  await robot.say(1.6, 1.4, hz);
  await Bun.sleep(4000);
  // The turn for this line: the newest user message of the LAST chat request that ends with this very line (an early speculative request, built before the voice was matched, can come first and is discarded; the addressed judge's request is not a chat turn). Older messages are history
  // (they keep the context lines of earlier turns), so only the last one says who was speaking now.
  const asked = stack.requests().slice(before).map((r: any) => (r.messages ?? []) as Array<{ role: string; content: unknown }>)
    .map((m) => m.filter((x) => x.role === "user").at(-1)).filter((m) => m && JSON.stringify(m.content).includes(text) && JSON.stringify(m.content).includes("Context for this turn"));
  return asked.length ? JSON.stringify(asked.at(-1)!.content) : "";
}

test("a learned voice is attributed to its name for addressing and memory, and another voice is not", async () => {
  await say("My name is Nova", 500);
  const people = (await (await owner.get("/api/people")).json()) as { people?: Array<{ display_name?: string; id?: string; role?: string }> } | Array<{ display_name?: string; id?: string; role?: string }>;
  const list = Array.isArray(people) ? people : people.people ?? [];
  expect(list.some((p) => p.display_name === "Nova"), "Nova was never learned: " + JSON.stringify(people).slice(0, 400) + " " + stack.paths.filter((p) => p.includes("embedding")).length).toBe(true);

  const same = await say("Hey Reachy, what should I cook tonight", 500);
  expect(same.length, "the model never got the line").toBeGreaterThan(0);
  expect(same, "the model was not told who was speaking").toMatch(/speaking[^"]{0,40}Nova|Nova[^"]{0,60}speaking/i);
  const other = await say("Hey Reachy, what is a good dinner for friends", 800);
  expect(other.length, "no model request for the stranger").toBeGreaterThan(0);
  expect(other, "a different voice was called Nova").not.toMatch(/speaking right now is Nova/);

  expect(list.find((p) => p.display_name === "Nova")?.role, "naming Nova must not make her more than a guest").toBe("guest");
  // Attribution is not permission: a guest keeps the child-safe band, and a spoken ask that only an adult may make still needs one.
  // Nova says something lasting about herself without the robot's name, right after the robot answered a stranger: it is not a follow-up to her,
  // so it is not answered, but it is kept as hers (read below). Then she asks by name, and the model is told who is speaking.
  await say("I like jazz music a lot", 500);
  const guest = await say("Hey Reachy, what music should we play tonight", 500);
  expect(guest, "the model was not told who was speaking on a guest's turn").toMatch(/speaking right now is Nova/);
  // What Nova said about herself is kept as hers: read the hub's own database from outside, as a person with the file would.
  const file = readdirSync(home.dataDir, { recursive: true }).map(String).find((f) => f.endsWith(".db") || f.endsWith(".sqlite"));
  expect(file, "no database in the hub's data directory").toBeDefined();
  const db = new Database(join(home.dataDir, file!), { readonly: true });
  const novaId = list.find((p: any) => p.display_name === "Nova")!.id;
  const kept = db.query("select text, person from memory_records where text like '%jazz%'").all() as Array<{ text: string; person: string | null }>;
  db.close();
  expect(kept.some((m) => m.person === novaId), "what Nova said about herself was not kept as hers: " + JSON.stringify(kept)).toBe(true);
}, 300_000);

test("PERCEPT-L5: a voice linked to a name is still linked after the hub restarts, and another voice is still not (plan P16)", async () => {
  await say("My name is Juniper", 300);
  expect(await say("Hey Reachy, what should I read tonight", 300), "Juniper's voice was not linked").toMatch(/speaking right now is Juniper/);
  robot.close();
  await home.restart();
  // The paired robot comes back with the credential it already holds, as a real one does after the hub restarts; it is not paired a second time.
  robot = await VoiceSocket.open(home, robotCookie);
  const other = await say("Hey Reachy, what is a good dinner for friends", 800);
  expect(other.length, "no model request for the other voice").toBeGreaterThan(0);
  expect(other, "another voice was called Juniper").not.toMatch(/speaking right now is Juniper/);
  expect(await say("Hey Reachy, what should I plant this spring", 300), "the link was lost in the restart").toMatch(/speaking right now is Juniper/);
}, 300_000);
