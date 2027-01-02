// PERCEPT-23: room speech is transcribed only while a television or music is heard. The robot's microphone hears (the stand-in sound classifier
// says "music_tv" or nothing); when the person asks what is playing, the hub asks the robot for a few seconds of the room's sound and has the
// Stack transcribe it only when a screen was heard. Stand-ins: the Stack classifies sound, reads pictures and transcribes; everything else is the
// real hub and the real robot voice client with its body helper.
import { afterAll, beforeAll, expect, test } from "bun:test";
import sharp from "sharp";
import { FakeStack, wavWithBursts } from "./fakeStack";
import { HomeProcess, pairRobot, type Session } from "./homeProcess";
import { RobotProcess } from "./robotProcess";

let home: HomeProcess;
let stack: FakeStack;
let owner: Session;
let deviceToken = "";
let robot: RobotProcess | undefined;
let robotId = "";
let tvOn = false;                                              // whether the stand-in sound classifier hears a television
let dialogueClips = 0;                                         // long transcription requests: the room-sound clips, not the person's own line
const DIALOGUE = "the lighthouse keeper said goodnight to the sea";
const TITLE = "The Wandering Lighthouse";
const textOf = (request: any) => JSON.stringify(request?.messages ?? "");

/** A television frame: dark picture with the title in large letters across the middle (blank: nothing on it). */
async function frame(title: string | null): Promise<Uint8Array> {
  const words = title ? `<text x="640" y="380" font-size="84" font-family="Helvetica" fill="white" text-anchor="middle">${title}</text><rect x="120" y="470" width="1040" height="14" fill="#c33"/>` : "";
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="720"><rect width="1280" height="720" fill="${title ? "#101830" : "#0b0b0b"}"/>${words}</svg>`;
  return new Uint8Array(await sharp(Buffer.from(svg)).jpeg({ quality: 90 }).toBuffer());
}
async function signature(jpeg: Uint8Array): Promise<number[]> {
  return Array.from(await sharp(jpeg).resize(16, 9, { fit: "fill" }).greyscale().raw().toBuffer());
}
async function busy(jpeg: Uint8Array): Promise<boolean> {
  const stats = await sharp(jpeg).greyscale().stats();
  return stats.channels[0]!.stdev > 12;
}
const imageOf = (request: any): string | null => {
  const found = /data:image\/[a-z]+;base64,([A-Za-z0-9+/=]+)/.exec(textOf(request));
  return found ? found[1]! : null;
};

beforeAll(async () => {
  const known: Array<{ title: string; sig: number[] }> = [{ title: TITLE, sig: await signature(await frame(TITLE)) }];
  stack = new FakeStack(
    async (request) => {
      const text = textOf(request);
      const messages: any[] = request?.messages ?? [];
      if (text.includes("Find flat images that appear inside it")) return '{"boxes":[]}';
      if (text.includes("You sort one picture")) { const b64 = imageOf(request); return b64 && (await busy(new Uint8Array(Buffer.from(b64, "base64")))) ? "media" : "unsure"; }
      if (text.includes("Say in at most 40 words what this video")) { const user = String([...messages].reverse().find((m: any) => m.role === "user")?.content ?? ""); const ev = /Evidence:\n([^\n]*)/.exec(user)?.[1] ?? ""; return JSON.stringify({ synopsis: ev ? `This looks like ${ev}.` : "I could not work out what this is." }); }
      const found = /investigate_screen[^}]*?reply\\?":\\?"([^"\\]*)/.exec(text)?.[1];      // the model passes on what the look found
      if (found) return found;
      if (messages.some((m) => m.images?.length || /data:image/.test(JSON.stringify(m)))) return "A television frame.";
      return "I am not sure.";
    },
    async (path, req) => {
      if (path.endsWith("/audio/events")) { await req.arrayBuffer(); return Response.json({ events: tvOn ? [{ class: "music_tv", score: 0.9 }] : [] }); }
      if (path.endsWith("/audio/transcriptions")) {
        const form = await req.formData();
        const bytes = ((form.get("file") ?? form.get("audio")) as unknown as Blob | null)?.size ?? 0;
        if (bytes > 200_000) { dialogueClips += 1; return Response.json({ text: DIALOGUE, detected_language: "en", language_confidence: 0.95 }); }
        return Response.json({ text: stack.heard.text, detected_language: stack.heard.language, language_confidence: stack.heard.confidence });
      }
      if (!path.endsWith("/images/text/read")) return undefined;
      const form = await req.formData();
      const jpeg = new Uint8Array(await (form.get("image") as unknown as Blob).arrayBuffer());
      const mine = await signature(jpeg);
      const match = known.find((k) => k.sig.reduce((sum, v, i) => sum + Math.abs(v - mine[i]!), 0) / k.sig.length < 8);
      return Response.json({ lines: match ? [{ text: match.title, box: [0, 0, 1, 1] }] : [], language: "en" });
    },
    (request) => {
      const names = (request?.tools ?? []).map((t: any) => t.function?.name);
      const asked = /what.s on|what is on|playing/i.test(JSON.stringify((request?.messages ?? []).filter((m: any) => m.role === "user").slice(-1)));
      const done = (request?.messages ?? []).some((m: any) => m.role === "tool");
      return names.includes("investigate_screen") && asked && !done ? [{ id: "call-1", type: "function", function: { name: "investigate_screen", arguments: "{}" } }] : undefined;
    },
  );
  stack.vision = true;
  home = await HomeProcess.boot();
  owner = home.session();
  expect((await owner.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" })).status).toBe(201);
  for (const [key, value] of [["engines.stack.url", stack.url], ["voice.duplex", true], ["home.robots.enabled", true]] as const) {
    expect((await owner.put("/api/settings", { scope: "household", key, value })).status).toBe(200);
  }
  deviceToken = (await pairRobot(home, owner)).deviceToken;
  // The owner set this robot to adult controls with an adult companion, so even a voice it does not know is treated as an adult's.
  robotId = ((await (await owner.get("/api/devices")).json()) as Array<{ id: string; kind: string }>).find((d) => d.kind === "robot")!.id;
  for (const [key, value] of [["robot.controls", "adult"], ["robot.companion.id", "lively-adult"], ["robot.answer_when_addressed", false]] as const) { // the question never says its name
    const set = await owner.put("/api/settings", { scope: `device:${robotId}`, key, value });
    expect(set.status, await set.clone().text()).toBe(200);
  }
}, 240_000);

afterAll(async () => { robot?.stop(); await stack?.stop(); await home?.destroy(); });

/** The question is spoken SPEAK_AT seconds into the robot's microphone. */
const SPEAK_AT = 4;

async function askAbout(picture: Uint8Array, arrived: (before: number) => boolean): Promise<string> {
  stack.heard = { text: "What is playing on the television right now", language: "en", confidence: 0.95 };
  const before = stack.spoken.length;
  const before_requests = stack.requests().length;
  robot = await RobotProcess.start({ homeUrl: home.base, deviceToken, doaAngle: Math.PI / 2, speechAtStart: true, mic: wavWithBursts(SPEAK_AT + 30, [{ at: SPEAK_AT, seconds: 1.8, hz: 300 }]) });
  robot.see(picture);
  robot.faceAt(null);
  robot.wake();
  // Waits for what this round checks, not a fixed time: a busy machine can take minutes to get the question to the model.
  for (const until = Date.now() + 225_000; !arrived(before_requests) && Date.now() < until;) await Bun.sleep(250);
  await Bun.sleep(1_500);                                            // a transcription that should not happen would have been asked for by now
  robot.stop();
  return stack.spoken.slice(before).map((s) => s.text).join(" ");
}

test("with a television heard the room's words are asked for and transcribed; with none heard they are not", async () => {
  expect((await owner.put("/api/settings", { scope: `device:${robotId}`, key: "device.ambient", value: "continual" })).status).toBe(200);
  tvOn = false;
  await askAbout(await frame(TITLE), (from) => stack.requests().slice(from).some((r: any) => (r.messages ?? []).some((m: any) => m.role === "tool")));
  expect(stack.requests().some((r: any) => (r.messages ?? []).some((m: any) => m.role === "tool" && JSON.stringify(m).includes("investigate_screen"))), "the question never reached the screen tool, so this half proves nothing").toBe(true);
  expect(dialogueClips, "the room's words were transcribed with no television heard").toBe(0);
  expect(stack.requests().some((r: any) => JSON.stringify(r.messages ?? "").includes(DIALOGUE)), "room words reached the model with no television heard").toBe(false);
  tvOn = true;
  const named = await askAbout(await frame(TITLE), () => dialogueClips > 0 && stack.requests().some((r: any) => JSON.stringify(r.messages ?? "").includes(DIALOGUE)));
  expect(dialogueClips, "the room's words were never transcribed while a television was heard").toBeGreaterThan(0);
  void named;
  const wentToTheModel = (from: number) => stack.requests().slice(from).some((r: any) => JSON.stringify(r.messages ?? "").includes(DIALOGUE));
  expect(wentToTheModel(0), "the room's words never reached the model that works out what is playing").toBe(true);
}, 600_000);
