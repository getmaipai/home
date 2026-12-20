// PERCEPT-08: what the hub keeps about a taught logo is the shared thing record: a thing id, a kind, provenance and a clock stamp, and no
// vector or picture leaves with it. A thing is taught over the real chat routes and the hub's own listing is checked against the spec's shape.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { ThingRecord } from "@maipai/spec/gen/ts/thing-record.js";
import sharp from "sharp";
import { lastToolReply, pictureChat } from "./chatRig";
import { FakeStack } from "./fakeStack";
import { HomeProcess, type Session } from "./homeProcess";

let home: HomeProcess;
let stack: FakeStack;
let owner: Session;
const ask = pictureChat(() => home, () => owner);

beforeAll(async () => {
  stack = new FakeStack(
    (request) => (JSON.stringify(request?.messages ?? "").includes("You sort one picture") ? "media" : lastToolReply(request) ?? "I am looking at it."),
    async (path, req) => {
      if (path.endsWith("/images/things/fingerprint")) {
        await req.arrayBuffer();
        const vector = new Float32Array(64).fill(0.125);
        return Response.json({ model: "image-tool-dinov2-base", dims: 64, vector_b64: Buffer.from(vector.buffer).toString("base64") });
      }
      if (path.endsWith("/images/text/read")) { await req.arrayBuffer(); return Response.json({ lines: [{ text: "Juniper Records" }], language: "en" }); }
      return undefined;
    },
    (request) => {
      if (!(request?.tools ?? []).some((t: any) => t.function?.name === "identify_thing") || lastToolReply(request)) return undefined;
      return [{ id: "call-1", type: "function", function: { name: "identify_thing", arguments: JSON.stringify({ remember_as: "Juniper Records", logo: true }) } }];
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

test("PERCEPT-08: a taught logo is listed as a thing record of the shared shape, without its vector", async () => {
  const picture = new Uint8Array(await sharp({ create: { width: 300, height: 200, channels: 3, background: "#269" } }).png().toBuffer());
  await ask("This is our Juniper Records mark. Remember it as a logo.", picture);
  const { things } = (await (await owner.get("/api/perception/things")).json()) as { things: Array<Record<string, unknown>> };
  expect(things.length, "nothing was kept").toBe(1);
  const record = ThingRecord.parse(things[0]);
  expect(record.id).toMatch(/^thing-/);
  expect(record.kind).toBe("logo");
  expect(record.brand).toBe("Juniper Records");
  expect(record.hlc.length).toBeGreaterThan(0);
  expect(JSON.stringify(things[0])).not.toMatch(/vector|embedding/);
}, 200_000);

test("PERCEPT-08 a forgotten thing leaves the listing", async () => {
  await ask("This is our Juniper Records mark. Remember it as a logo.", new Uint8Array(await sharp({ create: { width: 300, height: 200, channels: 3, background: "#962" } }).png().toBuffer()));
  const list = async () => ((await (await owner.get("/api/perception/things")).json()) as { things: Array<{ id: string }> }).things;
  const kept = await list();
  expect(kept.length).toBeGreaterThan(0);
  for (const row of kept) expect((await owner.request(`/api/perception/things/${row.id}`, { method: "DELETE" })).status).toBeLessThan(300);
  expect(await list()).toEqual([]);
}, 120_000);
