// The "identify a thing" cluster over one real hub process: an adult attaches a picture in chat and asks what it is, the hub offers and runs the
// identify_thing tool, the same picture asked about again costs nothing, a logo shown once is kept under its name, and an admin can see and forget
// what was kept. Stand-ins: the Stack reads words off pictures, fingerprints them, and its model calls the tool. Everything else is the real hub.
import { afterAll, beforeAll, expect, test } from "bun:test";
import sharp from "sharp";
import { FakeStack } from "./fakeStack";
import { HomeProcess, type Session } from "./homeProcess";

/** The brand printed on the picture, which is also what the stand-in reader says it reads there. */
const BRAND = "Juniper Records";
/** The model id the fingerprint stand-in signs its vectors with, the one lib/placeSurvey.ts decodes against. */
const PLACE_MODEL = "image-tool-dinov2-base";
/** How many numbers one fingerprint has. */
const DIM = 64;
/** What the stand-in picture reader says it reads off the sign. */
const READ = { lines: [{ text: BRAND }, { text: "est. 1974" }], language: "en" };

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

/** One fingerprint per distinct picture: a unit vector seeded from the bytes, so the same picture always lands on the same vector and two
 * different pictures land on unrelated ones. */
function vectorOf(bytes: Uint8Array): Float32Array {
  let seed = 2166136261;
  for (const byte of bytes) { seed ^= byte; seed = Math.imul(seed, 16777619) >>> 0; }
  const out = new Float32Array(DIM);
  let total = 0;
  for (let i = 0; i < DIM; i++) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    out[i] = seed / 4294967296 - 0.5;
    total += out[i]! * out[i]!;
  }
  const norm = Math.sqrt(total) || 1;
  for (let i = 0; i < DIM; i++) out[i] = out[i]! / norm;
  return out;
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
  stack = new FakeStack(
    (request) => {
      const whole = JSON.stringify(request?.messages ?? "");
      if (whole.includes("You sort one picture")) return "media";
      if (whole.includes("You describe one picture")) return `A sign with ${BRAND} printed on it.`;
      return lastToolReply(request) ?? "I am looking at it.";
    },
    async (path, req) => {
      if (path.endsWith("/images/things/fingerprint")) {
        const form = await req.formData();
        const jpeg = new Uint8Array(await (form.get("image") as unknown as Blob).arrayBuffer());
        const vector = vectorOf(jpeg);
        return Response.json({ model: PLACE_MODEL, dims: DIM, vector_b64: Buffer.from(vector.buffer, vector.byteOffset, vector.byteLength).toString("base64") });
      }
      if (path.endsWith("/images/text/read")) {
        await req.arrayBuffer();
        return Response.json(READ);
      }
      if (path.endsWith("/video/split")) {
        await req.arrayBuffer();
        const frame = await sharp(Buffer.from(await signPicture())).jpeg().toBuffer();
        return Response.json({ frames: [{ at_ms: 0, jpeg_b64: frame.toString("base64") }, { at_ms: 1000, jpeg_b64: frame.toString("base64") }], audio_wav_b64: null, duration_ms: 2000 });
      }
      return undefined;
    },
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

afterAll(async () => { await stack?.stop(); await home?.destroy(); });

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

/** How many times the Stack was asked to look at a picture since request `from`: once for its fingerprint, once for its words. */
function looks(from: number): number {
  return stack.paths.slice(from).filter((p) => /\/images\/(things\/fingerprint|text\/read)$/.test(p)).length;
}

test("PERCEPT-27: a logo shown once is kept under the name the person gave it", async () => {
  const taught = await ask(`This is our ${BRAND} mark. Remember it as a logo.`, await signPicture());
  expect(taught).toContain(BRAND);
  expect(taught.toLowerCase(), "the mark was not kept under its name").toMatch(/keeping this as|remember/);
}, 180_000);

test("PERCEPT-25: an adult asks about an attached picture and the answer carries what the picture reader said", async () => {
  const before = stack.requests().length;
  const reply = await ask("What is this?", await signPicture());
  const sent = stack.requests().slice(before) as Array<{ tools?: Array<{ function?: { name?: string } }>; messages?: unknown[] }>;
  expect(sent.some((r) => (r.tools ?? []).some((t) => t.function?.name === "identify_thing")), "the identify tool was never offered").toBe(true);
  expect(sent.some((r) => (r.messages ?? []).some((m: any) => m.role === "tool")), "the identify tool never ran");
  const seen = stack.paths.slice(before);
  expect(seen.some((p) => p.endsWith("/images/things/fingerprint")), "the picture was never fingerprinted").toBe(true);
  expect(reply).toContain(READ.lines[0]!.text);
  expect(looks(before), "the picture was never sent to the Stack").toBeGreaterThan(0);
}, 180_000);

test("PERCEPT-18: the same picture asked about again is answered from memory and costs nothing", async () => {
  const picture = await signPicture();
  // Teaching drops what the last look answered, so the shows below start from a clean slate for these exact bytes.
  expect(await ask(`This is our ${BRAND} mark. Remember it as a logo.`, picture)).toContain(BRAND);
  const first = stack.paths.length;
  const named = await ask("What is this?", picture);
  expect(named).toContain(BRAND);
  expect(named.toLowerCase(), "the thing was not named from what was remembered").toMatch(/looks like|keeping this as/);
  expect(looks(first), "the first show never looked at the picture").toBeGreaterThan(0);

  const second = stack.paths.length;
  const again = await ask("What is this?", picture);
  expect(again).toContain(BRAND);
  expect(looks(second), "the second show looked at the picture again").toBe(0);
}, 180_000);

test("PERCEPT-19: an admin lists the remembered thing with its facts, a child is refused, and forgetting sends the next ask back to look", async () => {
  const things = await listedThings();
  const thing = things.find((t) => t.brand === BRAND);
  expect(thing, "the taught thing is not in the list").toBeTruthy();
  expect(thing!.kind).toBe("logo");
  expect(Array.isArray(thing!.facts)).toBe(true);
  expect(thing!.provenance.source).toBe("chat upload");
  expect(thing!.fingerprint ?? null, "a fingerprint value left the store").toBeNull();
  expect(JSON.stringify(thing!), "the vector left the store").not.toMatch(/embedding|model_sha256/);

  expect((await child.get("/api/perception/things")).status).toBe(403);

  for (const row of things) {
    const gone = await owner.request(`/api/perception/things/${row.id}`, { method: "DELETE" });
    expect(gone.status, await gone.clone().text()).toBe(200);
    expect(((await gone.json()) as { ok: boolean }).ok).toBe(true);
  }

  // Teaching again drops what the last look answered, so the ask after the forget really does go back to the Stack.
  const retaught = await ask(`This is our ${BRAND} mark. Remember it as a logo.`, await signPicture());
  expect(retaught).toContain(BRAND);
  for (const row of await listedThings()) {
    expect((await owner.request(`/api/perception/things/${row.id}`, { method: "DELETE" })).status).toBe(200);
  }

  const after = stack.paths.length;
  const looked = await ask("What is this?", await signPicture());
  expect(looks(after), "the ask after the forget did not look at the picture").toBeGreaterThan(0);
  expect(looked.toLowerCase(), "a forgotten thing was still named from memory").toMatch(/do not recognise|not recognize|could not tell/);
}, 180_000);
test("PERCEPT-26: an adult attaches a video and asks what it is; the hub has the Stack split it and looks at its frames", async () => {
  const turnId = `turn-${Math.random().toString(36).slice(2, 12)}`;
  const form = new FormData();
  form.append("file", new File([new Uint8Array([0, 0, 0, 24, 102, 116, 121, 112, 109, 112, 52, 50, 0, 0, 0, 0, 109, 112, 52, 50])], "clip.mp4", { type: "video/mp4" }));
  form.append("turn_id", turnId);
  if (conversationId) form.append("conversation_id", conversationId);
  const uploaded = await fetch(new URL("/api/attachments/upload-video", home.base), { method: "POST", headers: { cookie: owner.cookieHeader() }, body: form });
  expect(uploaded.status, await uploaded.clone().text()).toBe(201);
  conversationId = ((await uploaded.json()) as { conversation_id: string }).conversation_id;
  const before = stack.paths.length;
  let res = await owner.post("/api/turn", { surface: "chat", text: "What is this video?", conversation_id: conversationId, turn_id: turnId });
  for (let attempt = 0; res.status === 429 && attempt < 6; attempt++) { await Bun.sleep(2_100); res = await owner.post("/api/turn", { surface: "chat", text: "What is this video?", conversation_id: conversationId, turn_id: turnId }); }
  const raw = await res.text();
  expect(res.status, raw).toBe(200);
  const seen = stack.paths.slice(before);
  expect(seen.some((p) => p.endsWith("/video/split")), "the Stack was never asked to split the video").toBe(true);
  expect(seen.some((p) => p.endsWith("/images/things/fingerprint")), "no frame of the video was looked at").toBe(true);
  expect(raw, "the answer did not say what the video holds").toMatch(/do not recogni[sz]e what is in that video|looks like/i);

  const kid = await child.post("/api/turn", { surface: "chat", text: "What is this video?" });
  expect(JSON.stringify(await kid.text())).not.toMatch(/looks like/i);
}, 300_000);

test("a picture sent on the app's own route (/api/turn/stream) is answered, not an internal error (the offered tools stay within the model's limit)", async () => {
  const turnId = `turn-${Math.random().toString(36).slice(2, 12)}`;
  const form = new FormData();
  form.append("file", new File([await signPicture()], "sign.png", { type: "image/png" }));
  form.append("turn_id", turnId);
  const uploaded = await fetch(new URL("/api/attachments/upload", home.base), { method: "POST", headers: { cookie: owner.cookieHeader() }, body: form });
  expect(uploaded.status, await uploaded.clone().text()).toBe(201);
  const stored = (await uploaded.json()) as { conversation_id: string; image: unknown };
  let res = await owner.post("/api/turn/stream", { surface: "chat", text: "What is this?", conversation_id: stored.conversation_id, turn_id: turnId, images: [stored.image] });
  for (let attempt = 0; res.status === 429 && attempt < 6; attempt++) {
    await Bun.sleep(2_100);
    res = await owner.post("/api/turn/stream", { surface: "chat", text: "What is this?", conversation_id: stored.conversation_id, turn_id: turnId, images: [stored.image] });
  }
  const body = await res.text();
  expect(res.status, body.slice(0, 400)).toBe(200);
}, 180_000);
