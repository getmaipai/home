// PERCEPT-62: what one companion is taught stays with that companion. An adult shows a logo to companion A and has it remembered; companion B,
// asked about the very same picture, gets no help from it (the Stack is asked to look again), A still recalls it for free, and an admin can still
// forget it. Stand-ins: the Stack reads words off pictures, fingerprints them, and its model calls the tool. Everything else is the real hub.
import { afterAll, beforeAll, expect, test } from "bun:test";
import sharp from "sharp";
import { FakeStack } from "./fakeStack";
import { Database } from "bun:sqlite";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { HomeProcess, VoiceSocket, pairRobot, type Session } from "./homeProcess";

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
const conversations = new Map<string, string>();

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
      return [{ id: "call-1", type: "function", function: { name: "identify_thing", arguments: JSON.stringify({ remember_as: named ? (/This is our (.+?) mark/.exec(said)?.[1] ?? BRAND) : "", logo: named }) } }];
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
async function ask(companion: string, text: string, picture: Uint8Array): Promise<string> {
  if (!conversations.has(companion)) {
    const made = await owner.post("/api/conversations", { companion_id: companion });
    expect(made.status, await made.clone().text()).toBe(201);
    conversations.set(companion, ((await made.json()) as { id: string }).id);
  }
  conversationId = conversations.get(companion)!;
  const turnId = `turn-${Math.random().toString(36).slice(2, 12)}`;
  const form = new FormData();
  form.append("file", new File([picture], "sign.png", { type: "image/png" }));
  form.append("turn_id", turnId);
  if (conversationId) form.append("conversation_id", conversationId);
  const uploaded = await fetch(new URL("/api/attachments/upload", home.base), { method: "POST", headers: { cookie: owner.cookieHeader() }, body: form });
  expect(uploaded.status, await uploaded.clone().text()).toBe(201);
  const stored = (await uploaded.json()) as { conversation_id: string; image: { id: string; name: string; width: number; height: number; media_type: string } };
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


function looks(from: number): number {
  return stack.paths.slice(from).filter((p) => /\/images\/(things\/fingerprint|text\/read)$/.test(p)).length;
}

const A = "buddy";
const B = "pal";

test("PERCEPT-62: a logo taught to one companion is not used by another, and still forgets", async () => {
  const picture = await signPicture();
  expect(await ask(A, `This is our ${BRAND} mark. Remember it as a logo.`, picture)).toContain(BRAND);

  // A is asked twice: the first ask fingerprints the picture once, the second is answered for nothing.
  expect(await ask(A, "What is this?", picture)).toContain(BRAND);
  const aFrom = stack.paths.length;
  expect(await ask(A, "What is this?", picture)).toContain(BRAND);
  expect(looks(aFrom), "the companion that was taught did not recall it").toBe(0);

  // B is shown the same picture: it must go and look, because nothing taught to A is B's.
  const bFrom = stack.paths.length;
  await ask(B, "What is this?", picture);
  expect(looks(bFrom), "another companion answered from what companion A was taught").toBeGreaterThan(0);

  // An admin still sees and forgets what was kept.
  const listed = await owner.get("/api/perception/things");
  expect(listed.status).toBe(200);
  const things = ((await listed.json()) as { things: Array<{ id: string }> }).things;
  expect(things.length, "the admin list lost the taught thing").toBeGreaterThan(0);
  for (const row of things) expect((await owner.request(`/api/perception/things/${row.id}`, { method: "DELETE" })).status).toBe(200);
  const left = await owner.get("/api/perception/things");
  expect(((await left.json()) as { things: unknown[] }).things.length, "the admin forget left the thing behind").toBe(0);
}, 400_000);

/** One utterance at a pitch on one robot; returns what the model was sent for that line. */
async function say(robot: VoiceSocket, text: string, hz: number, every = false): Promise<string> {
  const before = stack.requests().length;
  stack.heard = { text, language: "en", confidence: 0.95 };
  await robot.say(1.6, 1.4, hz);
  await Bun.sleep(4000);
  const asked = stack.requests().slice(before).map((r: any) => (r.messages ?? []) as Array<{ role: string; content: unknown }>)
    .map((m) => m.filter((x) => x.role === "user").at(-1)).filter((m) => m && JSON.stringify(m.content).includes(text));
  // The early (held) turn may send a request that is thrown away once the speaker is known; the last one is the reply the bot gives.
  return asked.length ? JSON.stringify((every ? asked.map((m) => m!.content) : asked.at(-1)!.content)) : "";
}

test("PERCEPT-62: a person one bot met, and what that bot heard them say, stay with that bot's companion", async () => {
  for (const [key, value] of [["voice.duplex", true], ["home.robots.enabled", true], ["people.learn_at_home", true]] as const) {
    expect((await owner.put("/api/settings", { scope: "household", key, value })).status).toBe(200);
  }
  const pairedA = await pairRobot(home, owner, "Reachy A");
  const pairedB = await pairRobot(home, owner, "Reachy B");
  const robots = ((await (await owner.get("/api/devices")).json()) as Array<{ id: string; kind: string; label?: string; name?: string }>).filter((d) => d.kind === "robot");
  expect(robots.length, "two robots were not paired").toBeGreaterThanOrEqual(2);
  const [idA, idB] = [robots.find((r) => /A$/.test(r.label ?? r.name ?? ""))?.id ?? robots[0]!.id, robots.find((r) => /B$/.test(r.label ?? r.name ?? ""))?.id ?? robots[1]!.id];
  for (const [id, companion] of [[idA, A], [idB, B]] as const) {
    for (const [key, value] of [["robot.controls", "adult"], ["robot.companion.id", companion]] as const) {
      const set = await owner.put("/api/settings", { scope: `device:${id}`, key, value });
      expect(set.status, `${key}: ${await set.clone().text()}`).toBe(200);
    }
  }
  const robotA = await VoiceSocket.open(home, pairedA.cookie);
  const robotB = await VoiceSocket.open(home, pairedB.cookie);
  try {
    // Bot A meets Nova and keeps something she says about herself.
    await say(robotA, "My name is Nova", 500);
    const people = (await (await owner.get("/api/people")).json()) as { people?: Array<{ display_name?: string; id?: string }> } | Array<{ display_name?: string; id?: string }>;
    const list = Array.isArray(people) ? people : people.people ?? [];
    const nova = list.find((x) => x.display_name === "Nova");
    expect(nova, "bot A never learned Nova").toBeTruthy();
    expect(await say(robotA, "Hey Reachy, what should I cook tonight", 500), "bot A did not know Nova again").toMatch(/speaking[^"]{0,40}Nova|Nova[^"]{0,60}speaking/i);
    await say(robotA, "I like jazz music a lot", 500);

    // Bot B, a different companion, hears the same voice: it has never met her.
    const beforeB = stack.requests().length;
    const told = await say(robotB, "Hey Reachy, what is a good dinner for friends", 500, true);
    expect(told.length, "bot B never got the line").toBeGreaterThan(0);
    expect(told, "a bot with another companion called her by the name the first bot learned").not.toMatch(/speaking right now is Nova/);
    await say(robotB, "I like opera music a lot", 500);
    const toldB = stack.requests().slice(beforeB).map((r: any) => JSON.stringify(r.messages ?? [])).filter((m) => /dinner for friends|opera/.test(m));
    expect(toldB.length).toBeGreaterThan(0);
    for (const prompt of toldB) expect(prompt, "bot B's prompt names a person only bot A met: " + prompt.slice(Math.max(0, prompt.indexOf("Nova") - 200), prompt.indexOf("Nova") + 50)).not.toContain("Nova");
  } finally { robotA.close(); robotB.close(); }

  // What was kept is bound to the companion of the bot that heard it.
  const file = readdirSync(home.dataDir, { recursive: true }).map(String).find((f) => f.endsWith(".db") || f.endsWith(".sqlite"))!;
  const db = new Database(join(home.dataDir, file), { readonly: true });
  const kept = db.query("select text, companion_id from memory_records where text like '%jazz%' or text like '%opera%'").all() as Array<{ text: string; companion_id: string | null }>;
  const chats = db.query("select device_id, companion_id from conversations where surface = 'robot'").all() as Array<{ device_id: string; companion_id: string | null }>;
  db.close();
  expect(chats.length, "no robot conversations were kept").toBeGreaterThanOrEqual(2);
  for (const chat of chats) expect(chat.companion_id, "a robot's conversation is filed under another companion: " + JSON.stringify(chats)).toBe(chat.device_id === idA ? A : B);
  for (const row of kept) expect(row.companion_id, `"${row.text}" was kept for no companion in particular`).not.toBeNull();
  const jazz = kept.find((r) => /jazz/.test(r.text));
  expect(jazz?.companion_id, "what bot A heard is not bound to bot A's companion: " + JSON.stringify(kept)).toBe(A);
}, 600_000);

test("PERCEPT-L62: two companions taught different names for one picture each recall only their own", async () => {
  const picture = new Uint8Array(await sharp({ create: { width: 640, height: 480, channels: 3, background: "#5a3d8a" } }).png().toBuffer());
  const [mine, theirs] = ["Sprout Cycling", "Marlow Bakery"];
  expect(await ask(A, `This is our ${mine} mark. Remember it as a logo.`, picture)).toContain(mine);
  expect(await ask(B, `This is our ${theirs} mark. Remember it as a logo.`, picture)).toContain(theirs);
  const fromA = await ask(A, "What is this?", picture);
  expect(fromA, "companion A lost its own name for the picture").toContain(mine);
  expect(fromA, "companion A said what companion B was taught").not.toContain(theirs);
  const fromB = await ask(B, "What is this?", picture);
  expect(fromB, "companion B lost its own name for the picture").toContain(theirs);
  expect(fromB, "companion B said what companion A was taught").not.toContain(mine);
}, 400_000);
