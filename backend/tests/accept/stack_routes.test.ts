// PERCEPT-11, 12 and 15 end to end: the real hub asks the real Stack route code (run from source) to read the words on a picture, to fingerprint
// a thing and to split a video. Only the chat model is a stand-in. The pictures and the video are drawn and encoded here; nothing is downloaded.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import { FakeStack } from "./fakeStack";
import { HomeProcess, type Session } from "./homeProcess";
import { forward, startRealStack } from "./realStack";

const BRAND = "Juniper Records";

let real: { url: string; stop(): void };
const answered: Array<{ path: string; status: number; body: any }> = [];
let home: HomeProcess;
let stack: FakeStack;
let owner: Session;
let child: Session;
let ownerId = "";
let conversationId = "";

/** A picture with words printed across it: dark ground, light letters, enough detail that a sorter calls it media. */
async function signPicture(): Promise<Uint8Array> {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="900" height="600">
    <rect width="900" height="600" fill="#12261c"/>
    ${Array.from({ length: 40 }, (_, i) => `<rect x="${(i * 37) % 900}" y="${(i * 53) % 600}" width="24" height="9" fill="#e8d9a0" opacity="0.5"/>`).join("")}
    <circle cx="180" cy="150" r="90" fill="none" stroke="#f2e6c2" stroke-width="14"/>
    <text x="450" y="330" font-size="86" font-family="Helvetica" fill="#fdf6e3" text-anchor="middle">${BRAND}</text>
    <text x="450" y="430" font-size="44" font-family="Helvetica" fill="#c9d6c2" text-anchor="middle">est. 1974</text>
  </svg>`;
  return new Uint8Array(await sharp(Buffer.from(svg)).png().toBuffer());
}

/** The reply text of the newest tool message, as the model sees it. */
function lastToolReply(request: any): string | null {
  const tools = (request?.messages ?? []).filter((m: any) => m.role === "tool");
  const last = tools.at(-1);
  if (!last) return null;
  const content = typeof last.content === "string" ? last.content : JSON.stringify(last.content);
  return /"reply":"((?:[^"\\]|\\.)*)"/.exec(content)?.[1]?.replace(/\\"/g, "\"") ?? null;
}

beforeAll(async () => {
  real = await startRealStack();
  stack = new FakeStack(
    (request) => {
      const whole = JSON.stringify(request?.messages ?? "");
      if (whole.includes("You sort one picture")) return "media";
      if (whole.includes("You describe one picture")) return `A sign with ${BRAND} printed on it.`;
      return lastToolReply(request) ?? "I am looking at it.";
    },
    async (path, req) => (/\/(images\/(things\/fingerprint|text\/read)|video\/split)$/.test(path) ? forward(real.url, path, req, answered) : undefined),
    (request) => {
      const names = (request?.tools ?? []).map((t: any) => t.function?.name);
      if (!names.includes("identify_thing")) return undefined;
      const said = JSON.stringify((request?.messages ?? []).filter((m: any) => m.role === "user").slice(-1));
      if (!/what is this|recognise|remember|logo/i.test(said) || lastToolReply(request)) return undefined;
      // A turn where the person names the mark carries that name into the call; a plain ask carries none.
      const named = /remember/i.test(said);
      return [{ id: "call-1", type: "function", function: { name: "identify_thing", arguments: JSON.stringify({ remember_as: named ? BRAND : "", logo: named }) } }];
    },
  );
  stack.vision = true;
  home = await HomeProcess.boot();
  owner = home.session();
  expect((await owner.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" })).status).toBe(201);
  ownerId = ((await (await owner.get("/api/people")).json()) as Array<{ id: string; role?: string }>).find((p) => p.role === "owner")!.id;
  for (const [scope, key, value] of [["household", "engines.stack.url", stack.url], ["household", "perception.thing_memory", true], [`person:${ownerId}`, "chat.photo_uploads", true]] as const) {
    const set = await owner.put("/api/settings", { scope, key, value });
    expect(set.status, `${key}: ${await set.clone().text()}`).toBe(200);
  }
  const made = await owner.post("/api/people", { displayName: "Bramble", role: "child" });
  expect(made.status, await made.clone().text()).toBe(201);
  child = home.session();
  expect((await child.post("/api/auth/select", { personId: ((await made.json()) as { id: string }).id })).status).toBe(200);
}, 240_000);

/** Upload one picture on its own turn, then run the turn with it attached. Returns the reply the hub streamed. */
async function ask(text: string, picture: Uint8Array): Promise<string> {
  const turnId = `turn-${Math.random().toString(36).slice(2, 12)}`;
  const form = new FormData();
  form.append("file", new File([picture], "sign.png", { type: "image/png" }));
  form.append("turn_id", turnId);
  if (conversationId) form.append("conversation_id", conversationId);
  const uploaded = await fetch(new URL("/api/attachments/upload", home.base), { method: "POST", headers: { cookie: owner.cookieHeader() }, body: form });
  expect(uploaded.status, await uploaded.clone().text()).toBe(201);
  const stored = (await uploaded.json()) as { conversation_id: string; image: { id: string; name: string; width: number; height: number; media_type: string } };
  conversationId = stored.conversation_id;
  // One person gets five turns at a time and half a token back every two seconds, so a busy run waits its turn instead of failing.
  let res = await owner.post("/api/turn", { surface: "chat", text, conversation_id: conversationId, turn_id: turnId, images: [stored.image] });
  for (let attempt = 0; res.status === 429 && attempt < 6; attempt++) {
    await Bun.sleep(2_100);
    res = await owner.post("/api/turn", { surface: "chat", text, conversation_id: conversationId, turn_id: turnId, images: [stored.image] });
  }
  const raw = await res.text();
  expect(res.status, raw).toBe(200);
  const events = raw.split("\n").filter((line) => line.trim()).map((line) => JSON.parse(line) as any);
  const done = events.find((e) => e.type === "done") ?? events.find((e) => e.reply !== undefined);
  if (!done) throw new Error("the turn ended without a reply: " + raw.slice(0, 2000));
  return String(done.value?.reply?.text ?? done.reply?.text ?? events.filter((e) => e.type === "delta").map((e) => e.text).join(""));
}

/** Every thing the hub keeps, newest first. */
async function listedThings(): Promise<Array<{ id: string; kind: string; brand: string | null; facts: unknown[]; provenance: { source: string; at: string }; fingerprint?: unknown }>> {
  const res = await owner.get("/api/perception/things");
  expect(res.status, await res.clone().text()).toBe(200);
  return ((await res.json()) as { things: Array<{ id: string; kind: string; brand: string | null; facts: unknown[]; provenance: { source: string; at: string }; fingerprint?: unknown }> }).things;
}

afterAll(async () => { real?.stop(); await stack?.stop(); await home?.destroy(); });

const last = (suffix: string) => answered.filter((a) => a.path.endsWith(suffix)).at(-1);

test("PERCEPT-11: an adult asks about a picture and the Stack's own reader reads the words printed on it", async () => {
  await ask("What is this?", await signPicture());
  const read = last("/images/text/read");
  expect(read?.status, JSON.stringify(read?.body)).toBe(200);
  expect(JSON.stringify(read!.body.lines)).toMatch(/Juniper/i);
}, 300_000);

test("PERCEPT-12: the Stack's own fingerprint lets a taught thing be known again, and tells two pictures apart", async () => {
  expect(await ask(`This is our ${BRAND} mark. Remember it as a logo.`, await signPicture())).toContain(BRAND);
  const first = last("/images/things/fingerprint")!;
  expect(first.status, JSON.stringify(first.body)).toBe(200);
  expect(first.body.dims).toBeGreaterThan(100);
  expect((await listedThings()).some((t) => t.brand === BRAND), "nothing was kept").toBe(true);
  const other = await sharp({ create: { width: 900, height: 600, channels: 3, background: "#c03020" } }).png().toBuffer();
  await ask("What is this?", new Uint8Array(other));
  expect(last("/images/things/fingerprint")!.body.vector_b64).not.toBe(first.body.vector_b64);
}, 300_000);

test("PERCEPT-15: the Stack splits a real video into changed frames and the hub looks at them", async () => {
  const dir = mkdtempSync(join(tmpdir(), "clip-"));
  const clip = join(dir, "clip.mp4");
  const made = Bun.spawnSync(["ffmpeg", "-y", "-loglevel", "error", "-f", "lavfi", "-i", "color=c=red:s=320x240:d=2", "-f", "lavfi", "-i", "testsrc=s=320x240:d=2", "-filter_complex", "[0:v][1:v]concat=n=2:v=1:a=0", "-pix_fmt", "yuv420p", clip]);
  expect(made.exitCode, made.stderr.toString()).toBe(0);
  const bytes = readFileSync(clip);
  rmSync(dir, { recursive: true, force: true });
  const turnId = `turn-${Math.random().toString(36).slice(2, 12)}`;
  const form = new FormData();
  form.append("file", new File([new Uint8Array(bytes)], "clip.mp4", { type: "video/mp4" }));
  form.append("turn_id", turnId);
  const uploaded = await fetch(new URL("/api/attachments/upload-video", home.base), { method: "POST", headers: { cookie: owner.cookieHeader() }, body: form });
  expect(uploaded.status, await uploaded.clone().text()).toBe(201);
  const id = ((await uploaded.json()) as { conversation_id: string }).conversation_id;
  const before = answered.length;
  const say = () => owner.post("/api/turn", { surface: "chat", text: "What is this video?", conversation_id: id, turn_id: turnId });
  let res = await say();
  for (let attempt = 0; res.status === 429 && attempt < 6; attempt++) { await Bun.sleep(2_100); res = await say(); }
  expect(res.status, await res.clone().text()).toBe(200);
  await res.text();
  const split = answered.slice(before).find((a) => a.path.endsWith("/video/split"));
  expect(split?.status, JSON.stringify(split?.body)).toBe(200);
  expect(split!.body.frames.length, "no change of scene was found").toBeGreaterThanOrEqual(2);
  expect(answered.slice(before).some((a) => a.path.endsWith("/images/things/fingerprint") && a.status === 200), "no frame was looked at").toBe(true);
}, 300_000);

test("PERCEPT-24: an unknown picture is investigated (fingerprint, then its words), left unnamed, and investigated again next time", async () => {
  const picture = new Uint8Array(await sharp({ create: { width: 640, height: 480, channels: 3, background: "#204080" } }).png().toBuffer());
  for (const round of [1, 2]) {
    const before = answered.length;
    expect(await ask("What is this?", picture)).toMatch(/do not recogni[sz]e|could not tell/i);
    const ran = answered.slice(before).map((a) => a.path);
    expect(ran.some((p) => p.endsWith("/images/things/fingerprint")), `round ${round}: no fingerprint check`).toBe(true);
  }
}, 300_000);

test("PERCEPT-05: the Stack's text reader reads a Spanish sign, tags it Spanish", async () => {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="600"><rect width="1200" height="600" fill="#fdf6e3"/>
    <text x="600" y="200" font-size="64" font-family="Helvetica" fill="#101010" text-anchor="middle">Biblioteca del barrio</text>
    <text x="600" y="330" font-size="56" font-family="Helvetica" fill="#101010" text-anchor="middle">Abierta todos los días</text>
    <text x="600" y="450" font-size="56" font-family="Helvetica" fill="#101010" text-anchor="middle">por favor cierre la puerta</text></svg>`;
  const seen = answered.length;
  await ask("What is this?", new Uint8Array(await sharp(Buffer.from(svg)).png().toBuffer()));
  const read = answered.slice(seen).find((a) => a.path.endsWith("/images/text/read"));
  expect(read?.status, JSON.stringify(read?.body)).toBe(200);
  expect(JSON.stringify(read!.body.lines)).toMatch(/Biblioteca/i);
  expect(JSON.stringify(read!.body.lines)).toMatch(/puerta/i);
  expect(read!.body.language).toBe("es");
}, 300_000);
