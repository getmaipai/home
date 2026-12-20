// PERCEPT-27, the case found live: a taught logo is known again on a different item, where the picture vectors have nothing in common. The
// stand-in picture model sees which mark is drawn (by its color) and answers the hub's three questions; the hub keeps only the mark's shape in
// words, names the mark on another item, names nothing on a different mark, and forgets when asked.
import { afterAll, beforeAll, expect, test } from "bun:test";
import sharp from "sharp";
import { lastToolReply, pictureChat } from "./chatRig";
import { FakeStack } from "./fakeStack";
import { HomeProcess, type Session } from "./homeProcess";
import { forward, startRealStack } from "./realStack";

const BRAND = "Juniper Athletics";
const SHAPE = "a solid triangle pointing upward";
let home: HomeProcess;
let stack: FakeStack;
let owner: Session;
const ask = pictureChat(() => home, () => owner);
const asked: string[] = [];
/** Set by the case that wants the Stack's own picture fingerprint instead of the unrelated stand-in vectors. */
let realUrl: string | null = null;
const answered: Array<{ path: string; status: number; body: any }> = [];

/** An item of one color with a mark on it: the yellow mark is the taught triangle, the blue one is some other mark. */
async function item(background: string, mark: "yellow" | "blue"): Promise<Uint8Array> {
  const drawn = mark === "yellow" ? '<polygon points="300,120 440,380 160,380" fill="#ffe000"/>' : '<circle cx="300" cy="250" r="130" fill="#0030ff"/>';
  return new Uint8Array(await sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="600" height="500"><rect width="600" height="500" fill="${background}"/>${drawn}</svg>`)).png().toBuffer());
}

/** Is the yellow mark in the picture the hub sent? */
async function seesTheMark(request: any): Promise<boolean> {
  const url = JSON.stringify(request?.messages ?? []).match(/data:image\/[a-z]+;base64,([A-Za-z0-9+/=]+)/)?.[1];
  if (!url) return false;
  const { data, info } = await sharp(Buffer.from(url, "base64")).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  let yellow = 0;
  for (let i = 0; i < data.length; i += info.channels) if (data[i]! > 200 && data[i + 1]! > 180 && data[i + 2]! < 90) yellow++;
  return yellow > info.width * info.height * 0.03;
}

/** Unrelated vectors for any two different pictures, so only the described shape can connect two items. */
function vectorOf(bytes: Uint8Array): Float32Array {
  let seed = 2166136261;
  for (const byte of bytes) { seed ^= byte; seed = Math.imul(seed, 16777619) >>> 0; }
  const out = Float32Array.from({ length: 64 }, () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 4294967296 - 0.5; });
  const norm = Math.hypot(...out) || 1;
  return out.map((v) => v / norm);
}

beforeAll(async () => {
  stack = new FakeStack(
    async (request) => {
      const whole = JSON.stringify(request?.messages ?? "");
      if (whole.includes("Box the brand logo")) return '{"box":null}';
      if (whole.includes("Describe only the shape")) return SHAPE;
      if (whole.includes("A remembered logo mark")) { const same = await seesTheMark(request); asked.push(`same=${same}`); return `{"here":"a shape","same":${same}}`; }
      if (whole.includes("Which best matches")) return `{"choice":"${(await seesTheMark(request)) ? "A" : "F"}"}`;
      if (whole.includes("You sort one picture")) return "media";
      if (whole.includes("You describe one picture")) return "A shirt with a mark on it.";
      return lastToolReply(request) ?? "I am looking at it.";
    },
    async (path, req) => {
      if (path.endsWith("/images/things/fingerprint")) {
        if (realUrl) return forward(realUrl, path, req, answered);
        const form = await req.formData();
        const vector = vectorOf(new Uint8Array(await (form.get("image") as unknown as Blob).arrayBuffer()));
        return Response.json({ model: "image-tool-dinov2-base", dims: 64, vector_b64: Buffer.from(vector.buffer).toString("base64") });
      }
      if (path.endsWith("/images/text/read")) { await req.arrayBuffer(); return Response.json({ lines: [], language: "en" }); }
      return undefined;
    },
    (request) => {
      if (!(request?.tools ?? []).some((t: any) => t.function?.name === "identify_thing")) return undefined;
      const said = JSON.stringify((request?.messages ?? []).filter((m: any) => m.role === "user").slice(-1));
      if (!/what is this|remember/i.test(said) || lastToolReply(request)) return undefined;
      const named = /remember/i.test(said);
      return [{ id: "call-1", type: "function", function: { name: "identify_thing", arguments: JSON.stringify({ remember_as: named ? BRAND : "", logo: named }) } }];
    },
  );
  stack.vision = true;
  home = await HomeProcess.boot();
  owner = home.session();
  expect((await owner.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" })).status).toBe(201);
  const ownerId = ((await (await owner.get("/api/people")).json()) as Array<{ id: string }>)[0]!.id;
  for (const [scope, key, value] of [["household", "engines.stack.url", stack.url], ["household", "perception.thing_memory", true], [`person:${ownerId}`, "chat.photo_uploads", true]] as const) {
    expect((await owner.put("/api/settings", { scope, key, value })).status, key).toBe(200);
  }
}, 240_000);

afterAll(async () => { await stack?.stop(); await home?.destroy(); });

test("PERCEPT-27: a taught logo is named on a different item, not on another mark, and not after it is forgotten", async () => {
  expect(await ask(`This is our ${BRAND} mark. Remember it as a logo.`, await item("#ffffff", "yellow"))).toContain(BRAND);
  expect(await ask("What is this?", await item("#203040", "blue")), "a different mark was given the taught name").not.toContain(BRAND);
  expect(await ask("What is this?", await item("#883311", "yellow")), "the mark was not known on another item; asked: " + asked.join()).toContain(BRAND);
  const things = ((await (await owner.get("/api/perception/things")).json()) as { things: Array<{ id: string }> }).things;
  for (const row of things) expect((await owner.request(`/api/perception/things/${row.id}`, { method: "DELETE" })).status).toBeLessThan(300);
  expect(await ask("What is this?", await item("#114422", "yellow")), "a forgotten logo was still named").not.toContain(BRAND);
}, 300_000);

test("PERCEPT-L1: with the Stack's own fingerprint, three unrelated pictures are not given the taught logo's name and the taught item is", async () => {
  const real = await startRealStack();
  realUrl = real.url;
  try {
    const draw = async (body: string) => new Uint8Array(await sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="600" height="500">${body}</svg>`)).png().toBuffer());
    const unrelated = [
      await draw(Array.from({ length: 120 }, (_, i) => `<rect x="${(i % 12) * 50}" y="${Math.floor(i / 12) * 50}" width="50" height="50" fill="${(i + Math.floor(i / 12)) % 2 ? "#000000" : "#ffffff"}"/>`).join("")),
      await draw('<rect width="600" height="500" fill="#87ceeb"/><rect y="320" width="600" height="180" fill="#2e7d32"/><circle cx="480" cy="90" r="45" fill="#ffffff"/><polygon points="80,320 220,140 360,320" fill="#6d6d6d"/>'),
      await draw('<rect width="600" height="500" fill="#f4f4f4"/>' + Array.from({ length: 14 }, (_, i) => `<rect x="60" y="${50 + i * 30}" width="${300 + (i * 37) % 180}" height="10" fill="#222222"/>`).join("")),
    ];
    const taught = await item("#ffffff", "yellow");
    expect(await ask(`This is our ${BRAND} mark. Remember it as a logo.`, taught)).toContain(BRAND);
    for (const [n, picture] of unrelated.entries()) expect(await ask("What is this?", picture), `unrelated picture ${n + 1} was given the taught name`).not.toContain(BRAND);
    expect(await ask("What is this?", taught), "the taught item was not named").toContain(BRAND);
    const prints = answered.filter((a) => a.path.endsWith("/images/things/fingerprint"));
    expect(prints.length).toBeGreaterThanOrEqual(4);
    for (const print of prints) { expect(print.status, JSON.stringify(print.body)).toBe(200); expect(print.body.dims).toBeGreaterThan(100); }
  } finally { realUrl = null; real.stop(); }
}, 400_000);
