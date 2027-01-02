// G08: the robot's camera looks at a television. A frame with a known title on it: asked "what is on", the robot names the title, found from the
// words on the screen. A blank frame: it says it cannot tell. Stand-ins: the Stack's picture reader knows the screens this test rendered (it
// matches a frame to a screen by its look, as a reader that knew these titles would), the picture sorter calls any frame with detail "media"
// and a flat one "unsure", and the model asks to look at the screen when it hears the question. Everything else is the real hub and robot.
import { afterEach, beforeEach, expect, test } from "bun:test";
import sharp from "sharp";
import { FakeStack, wavWithBursts } from "./fakeStack";
import { HomeProcess, pairRobot, type Session } from "./homeProcess";
import { RobotProcess } from "./robotProcess";
import { forward, startRealStack } from "./realStack";

let home: HomeProcess;
let stack: FakeStack;
let owner: Session;
let deviceToken = "";
let robot: RobotProcess | undefined;
/** Set by the case that wants the Stack's own text reader instead of the stand-in that knows this file's screens. */
let realUrl: string | null = null;
const answered: Array<{ path: string; status: number; body: any }> = [];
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

// A fresh Home for every case: a shared one carried the conversation and its earlier looks into the next case.
beforeEach(async () => {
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
      if (!path.endsWith("/images/text/read")) return undefined;
      if (realUrl) return forward(realUrl, path, req, answered);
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
  const robotId = ((await (await owner.get("/api/devices")).json()) as Array<{ id: string; kind: string }>).find((d) => d.kind === "robot")!.id;
  for (const [key, value] of [["robot.controls", "adult"], ["robot.companion.id", "lively-adult"], ["robot.answer_when_addressed", false]] as const) {
    const set = await owner.put("/api/settings", { scope: `device:${robotId}`, key, value });
    expect(set.status, await set.clone().text()).toBe(200);
  }
}, 240_000);

afterEach(async () => { robot?.stop(); await stack?.stop(); await home?.destroy(); });

const CANNOT = /could not|cannot|can't|not sure|did not look into/;
/** The question is spoken SPEAK_AT seconds into the robot's microphone. */
const SPEAK_AT = 4;

/** Asks and waits for the event itself (the answer this round checks), not a fixed time: a loaded machine starts the robot late. */
async function askAbout(picture: Uint8Array, answered: (said: string) => boolean): Promise<string> {
  stack.heard = { text: "What is playing on the television right now", language: "en", confidence: 0.95 };
  const before = stack.spoken.length;
  robot = await RobotProcess.start({ homeUrl: home.base, deviceToken, doaAngle: Math.PI / 2, speechAtStart: true, mic: wavWithBursts(SPEAK_AT + 20, [{ at: SPEAK_AT, seconds: 1.8, hz: 300 }]) });
  robot.see(picture);
  robot.faceAt(null);
  robot.wake();
  // A loaded machine starts the robot late: wait until it has answered, then let it finish speaking. The checks below are unchanged.
  // The robot's own opening lines count as speech, so a case whose answer can be slow (a real reader, cold) names the words to wait for.
  const said = () => stack.spoken.slice(before).map((s) => s.text).join(" ");
  for (const until = Date.now() + 150_000; !answered(said()) && Date.now() < until;) await Bun.sleep(250);
  await Bun.sleep(1_500);                                            // anything it adds to the answer is still counted
  robot.stop();
  return stack.spoken.slice(before).map((s) => s.text).join(" ");
}

test("a frame with a title on it is named, and a blank frame is not", async () => {
  const named = await askAbout(await frame(TITLE), (said) => said.includes(TITLE));
  expect(named, "the robot did not name what was on the screen").toContain(TITLE);
  // A blank screen may not be read at all, so the wait is for the question to reach the model and the robot to say it cannot tell.
  const requestsBefore = stack.requests().length;
  const questionAsked = () => stack.requests().slice(requestsBefore).some((r: any) => JSON.stringify(r.messages ?? "").includes("What is playing"));
  const blank = await askAbout(await frame(null), (said) => questionAsked() && CANNOT.test(said.toLowerCase()));
  expect(blank, "the robot named a title from a blank screen").not.toContain(TITLE);
  expect(blank.toLowerCase(), "the robot did not say it could not tell").toMatch(/could not|cannot|can't|not sure|did not look into/);
}, 400_000);

test("PERCEPT-01: the Stack's own reader reads a title no stand-in knows off the screen, and the robot says it", async () => {
  const real = await startRealStack();
  realUrl = real.url;
  try {
    const other = "The Copper Orchard";
    // A fresh Stack's first read is slow (over 20 s on a loaded machine, the hub's limit), so it is read once before the robot looks.
    const warm = new FormData();
    warm.append("image", new Blob([new Uint8Array(await frame(other))], { type: "image/jpeg" }), "warm.jpg");
    expect((await fetch(`${real.url}/v1/images/text/read`, { method: "POST", body: warm })).status).toBe(200);
    const said = await askAbout(await frame(other), (text) => text.includes("Copper Orchard"));
    const read = answered.find((a) => a.path.endsWith("/images/text/read"));
    expect(read?.status, JSON.stringify(read?.body)).toBe(200);
    expect(JSON.stringify(read!.body.lines)).toContain("Copper Orchard");
    expect(said, "the robot did not say the title that was on the screen").toContain("Copper Orchard");
    expect(said).not.toContain(TITLE);
  } finally { realUrl = null; real.stop(); }
}, 400_000);

test("PERCEPT-L3: a busy picture with no words on it is given no show's name", async () => {
  const shapes = Array.from({ length: 60 }, (_, i) => `<circle cx="${(i * 211) % 1280}" cy="${(i * 97) % 720}" r="${20 + (i % 5) * 14}" fill="${["#c33", "#3c6", "#36c", "#dc3"][i % 4]}"/>`).join("");
  const picture = new Uint8Array(await sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="720"><rect width="1280" height="720" fill="#234"/>${shapes}</svg>`)).jpeg({ quality: 90 }).toBuffer());
  const before = stack.paths.length;
  const said = await askAbout(picture, (text) => stack.paths.slice(before).some((p) => p.endsWith("/images/text/read")) && CANNOT.test(text.toLowerCase()));
  expect(stack.paths.slice(before).some((p) => p.endsWith("/images/text/read")), "the screen was never read").toBe(true);
  expect(said, "a show was named from a picture with no words").not.toContain(TITLE);
  expect(said.toLowerCase(), "the robot did not say it could not tell").toMatch(/could not|cannot|can't|not sure|did not look into/);
}, 300_000);
