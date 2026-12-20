// PERCEPT-28, end to end with the real services: an adult asks who is on the screen. The hub takes one frame from a camera, reads the title's cast
// from Wikidata, matches the face against their headshots from Wikimedia Commons with the real face models, and names the person. Asked again with
// web search off, it names them from what it remembered. Real network (bench lane): the frame shows a public-domain picture fetched at run time.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { copyFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import sharp from "sharp";
import { DETECTOR_FILE, EMBEDDER_FILE, FACE_MODELS, faceNumbers } from "./faceClient";
import { FakeStack } from "./fakeStack";
import { HomeProcess, type Session } from "./homeProcess";

const TITLE = "The Great Dictator";
const EXPECTED = "Charlie Chaplin";
const CAMERA = "camera.living_room";
const PICTURE_OF = "https://www.wikidata.org/w/api.php?action=wbgetclaims&entity=Q882&property=P18&format=json";
const AGENT = { "User-Agent": "MaiPaiHomeAcceptTest/1.0" };
let home: HomeProcess;
let stack: FakeStack;
let ha: ReturnType<typeof Bun.serve>;
let owner: Session;

beforeAll(async () => {
  const claim = (await (await fetch(PICTURE_OF, { headers: AGENT })).json()) as { claims: { P18: Array<{ mainsnak: { datavalue: { value: string } } }> } };
  const file = claim.claims.P18[0]!.mainsnak.datavalue.value.replaceAll(" ", "_");
  const picture = await fetch(`https://commons.wikimedia.org/wiki/Special:FilePath/${encodeURIComponent(file)}?width=500`, { headers: AGENT });
  expect(picture.ok, "Wikimedia Commons did not give the picture: " + picture.status).toBe(true);
  // A frame of a screen: the picture, a little dimmer, inside a dark border.
  const inner = await sharp(Buffer.from(await picture.arrayBuffer())).resize(480).modulate({ brightness: 0.92 }).jpeg().toBuffer();
  const frame = new Uint8Array(await sharp(inner).extend({ top: 60, bottom: 60, left: 120, right: 120, background: "#101010" }).jpeg({ quality: 85 }).toBuffer());
  ha = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: (req) => new URL(req.url).pathname === `/api/camera_proxy/${CAMERA}` ? new Response(frame, { headers: { "content-type": "image/jpeg" } }) : new Response("{}") });
  stack = new FakeStack(
    (request) => {
      if (JSON.stringify(request?.messages ?? "").includes("You sort one picture")) return "media";
      const said = (request?.messages ?? []).filter((m: any) => m.role === "tool").at(-1);
      return said ? String(typeof said.content === "string" ? said.content : JSON.stringify(said.content)) : "Let me look.";
    },
    undefined,
    (request) => {
      if (!(request?.tools ?? []).some((t: any) => t.function?.name === "who_is_that") || (request?.messages ?? []).some((m: any) => m.role === "tool")) return undefined;
      return [{ id: "call-1", type: "function", function: { name: "who_is_that", arguments: JSON.stringify({ title: TITLE }) } }];
    },
  );
  stack.vision = true;
  home = await HomeProcess.boot();
  owner = home.session();
  expect((await owner.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" })).status).toBe(201);
  for (const [key, value] of [["engines.stack.url", stack.url], ["home.base_url", `http://localhost:${ha.port}`], ["home.access_token", "test-token"], ["perception.cameras", CAMERA]] as const) {
    expect((await owner.put("/api/settings", { scope: "household", key, value })).status, key).toBe(200);
  }
  const dir = join(home.dataDir, "models", "robot-assets");
  mkdirSync(dir, { recursive: true });
  for (const model of [DETECTOR_FILE, EMBEDDER_FILE]) copyFileSync(join(FACE_MODELS, model), join(dir, model));
}, 240_000);

afterAll(async () => { await stack?.stop(); ha?.stop(true); await home?.destroy(); });

/** Ask in a new chat and return what the tool told the model. */
async function whoIsOnScreen(): Promise<string> {
  const before = stack.requests().length;
  await (await owner.post("/api/turn", { surface: "chat", text: `Who is that on the screen? We are watching ${TITLE}.` })).text();
  return stack.requests().slice(before).flatMap((r: any) => (r.messages ?? []).filter((m: any) => m.role === "tool")).map((m: any) => JSON.stringify(m.content)).join("\n");
}

test("PERCEPT-28: a performer is named from the title's cast, and from memory once search is off", async () => {
  expect(await whoIsOnScreen(), home.log.join("").slice(-1500)).toContain(EXPECTED);
  expect((await owner.put("/api/settings", { scope: "household", key: "chat.search_assist", value: "off" })).status).toBe(200);
  expect(await whoIsOnScreen(), "the remembered performer was not recalled").toContain(EXPECTED);
}, 300_000);

test("PERCEPT-09: a remembered performer's print is its own kind, apart from a household member's", async () => {
  const astronaut = process.env.FACE_PERSON_PNG ?? `${process.env.HOME}/Developer/github.com/getmaipai/home/data-scratch/swap-bench/venv/lib/python3.11/site-packages/skimage/data/astronaut.png`;
  const me = ((await (await owner.get("/api/people")).json()) as Array<{ id: string }>)[0]!.id;
  const face = await faceNumbers(new Uint8Array(await sharp(astronaut).jpeg().toBuffer()));
  expect((await owner.post("/api/biometric-prints/enrollments", { person_id: me, model_id: "sface-2021dec", samples: [{ embedding: face }] })).status).toBe(201);
  const mine = (await (await owner.get(`/api/biometric-prints?personId=${me}`)).json()) as Array<{ subject_kind: string }>;
  expect([...new Set(mine.map((row) => row.subject_kind))]).toEqual(["household"]);
  const performers = await (await owner.get("/api/biometric-prints/performers")).text();
  expect(performers, "the performer named on screen is not kept as a performer").toContain(EXPECTED);
  expect(JSON.stringify(mine), "a performer's print sits among a household member's").not.toContain(EXPECTED);
}, 200_000);

test("PERCEPT-09 a forgotten performer's print is gone", async () => {
  const list = async () => (await (await owner.get("/api/biometric-prints/performers")).json()) as unknown;
  await whoIsOnScreen();
  const rows = (value: unknown) => (Array.isArray(value) ? value : (value as { performers: unknown[] }).performers) as Array<{ id: string }>;
  const kept = rows(await list());
  expect(kept.length).toBeGreaterThan(0);
  for (const row of kept) expect((await owner.request(`/api/biometric-prints/performers/${row.id}`, { method: "DELETE" })).status).toBeLessThan(300);
  expect(JSON.stringify(await list())).not.toContain(EXPECTED);
}, 120_000);
