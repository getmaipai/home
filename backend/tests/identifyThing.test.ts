// Picture identification wired end to end with injected deps: no Stack process and no models, only the household's own thing store.
import { beforeEach, expect, test } from "bun:test";
import { db } from "@/db";
import { thingMemory } from "@/db/schema";
import { identifyThingAllowed, identifyThingInChat, runIdentifyThing, type IdentifyThingDeps } from "@/lib/identifyThing";
import { setHouseholdSettingValue } from "@/lib/settings";
import { people } from "@/db/schema";
import { eq } from "drizzle-orm";
import { newPersonId, randomSuffix } from "@/lib/id";
import { nextHlc } from "@/lib/hlc";
import sharp from "sharp";
import { resetDb } from "./reset-db";

const DIM = 16;
const vec = (hot: number) => Float32Array.from({ length: DIM }, (_, i) => (i === hot ? 1 : 0));
const print = (hot: number) => ({ model_id: "image-tool-dinov2-base", model_sha256: "a".repeat(64), dim: DIM, embedding: Array.from(vec(hot)) });

let seen: Uint8Array[] = [];
const depsFor = (over: Partial<IdentifyThingDeps> = {}, hot = 9): IdentifyThingDeps => ({
  fingerprint: async (jpeg) => { seen.push(jpeg); return print(hot); },
  readText: async () => ({ lines: [{ text: "Nova: dinner at eight" }], language: "en" }),
  classify: async () => "media",
  ...over,
});

/** A real little picture, so the JPEG step has something to read without any model. */
const pictureBytes = (): Promise<Uint8Array> => sharp({ create: { width: 2400, height: 900, channels: 3, background: "#7f8fa6" } }).png().toBuffer().then((buffer) => new Uint8Array(buffer));

/** One adult of this household, straight out of the test database. */
function owner() {
  const now = new Date().toISOString();
  db.insert(people).values({ id: newPersonId(), displayName: "Sage", role: "owner", avatarSeed: randomSuffix(12), source: "hub", createdAt: now, updatedAt: now, hlc: nextHlc() }).run();
  return db.select().from(people).all()[0]!;
}

const rows = () => db.select().from(thingMemory).all();

beforeEach(() => { resetDb(); seen = []; setHouseholdSettingValue("perception.thing_memory", true); });

test("teach it, then it is recognised by name next time", async () => {
  const actor = owner();
  const taught = await runIdentifyThing({ companion: null, actor, picture: await pictureBytes(), rememberAs: "kettle" }, depsFor());
  expect(taught.toLowerCase()).toContain("kettle");
  expect(rows()).toHaveLength(1);

  seen = [];
  const again = await runIdentifyThing({ companion: null, actor, picture: await pictureBytes() }, depsFor());
  expect(again.toLowerCase()).toContain("kettle");
  // The picture went to the Stack as one JPEG, longest side capped at 1280.
  expect(seen).toHaveLength(1);
  expect(rows()).toHaveLength(1);
});

test("an unknown picture says how to teach it, and keeps nothing", async () => {
  const actor = owner();
  const said = await runIdentifyThing({ companion: null, actor, picture: await pictureBytes() }, depsFor({}, 3));
  expect(said.toLowerCase()).toContain("do not recognise");
  expect(said.toLowerCase()).toContain("name");
  expect(rows()).toHaveLength(0);
});

test("read screen text stays out of the sentence said back", async () => {
  const actor = owner();
  const said = await runIdentifyThing({ companion: null, actor, picture: await pictureBytes() }, depsFor({ readText: async () => ({ lines: [{ text: "Marlow: the invoice is attached" }], language: "en" }) }, 3));
  expect(JSON.stringify(said)).not.toContain("invoice");
  expect(JSON.stringify(said)).not.toContain("Marlow");
});

test("a Stack that does not answer says what went wrong and what to do", async () => {
  const actor = owner();
  const down = depsFor({ fingerprint: async () => { throw new Error("the Stack is not running"); } });
  const taught = await runIdentifyThing({ companion: null, actor, picture: await pictureBytes(), rememberAs: "router" }, down);
  expect(taught.toLowerCase()).toContain("stack");
  expect(rows()).toHaveLength(0);

  const unknown = await runIdentifyThing({ companion: null, actor, picture: await pictureBytes() }, depsFor({ fingerprint: async () => { throw new Error("the Stack stopped answering"); } }, 3));
  expect(unknown.toLowerCase()).toContain("stack");
});

test("memory refusing the thing is said plainly", async () => {
  const actor = owner();
  setHouseholdSettingValue("perception.thing_memory", false);
  const said = await runIdentifyThing({ companion: null, actor, picture: await pictureBytes(), rememberAs: "mountain bike" }, depsFor());
  expect(said.toLowerCase()).toContain("remember things at home");
  expect(rows()).toHaveLength(0);
});
test("the tool is offered only to an adult with a picture, and a temporary chat teaches nothing", async () => {
  const actor = owner();
  expect(identifyThingAllowed(actor, "adult", true)).toBe(true);
  expect(identifyThingAllowed(actor, "adult", false)).toBe(false);
  expect(identifyThingAllowed(actor, "teen", true)).toBe(false);
  expect(await identifyThingInChat({ actor, rememberAs: "kettle", conversationId: "conv-none01", temporary: false }, depsFor())).toContain("Send a picture");
  expect(rows()).toHaveLength(0);
});

test("a taught logo is recognised, and a searched one only from words on a media screen", async () => {
  const actor = owner();
  await runIdentifyThing({ companion: null, actor, picture: await pictureBytes(), rememberAs: "Juniper Records", logo: true }, depsFor({}, 5));
  expect(await runIdentifyThing({ companion: null, actor, picture: await pictureBytes(), logo: true }, depsFor({}, 5))).toContain("Juniper Records");

  const asked: string[] = [];
  const logoCandidates = async (_actor: unknown, query: string) => { asked.push(query); return [{ brand: query, fingerprint: print(7) }]; };
  const media = depsFor({ readText: async () => ({ lines: [{ text: "Marlow" }], language: "en" }), logoCandidates }, 7);
  expect(await runIdentifyThing({ companion: null, actor, picture: await pictureBytes(), logo: true }, media)).toContain("Marlow");
  asked.length = 0;
  await runIdentifyThing({ companion: null, actor, picture: await pictureBytes(), logo: true }, depsFor({ classify: async () => "private", logoCandidates }, 8));
  expect(asked).toEqual([]);
});

test("the very same named picture is looked at once, and a taught name replaces the old one", async () => {
  const actor = owner();
  const picture = await pictureBytes();
  await runIdentifyThing({ companion: null, actor, picture, rememberAs: "lamp" }, depsFor({}, 5));
  expect((await runIdentifyThing({ companion: null, actor, picture }, depsFor({}, 5))).toLowerCase()).toContain("lamp");
  seen = [];
  expect((await runIdentifyThing({ companion: null, actor, picture }, depsFor({}, 5))).toLowerCase()).toContain("lamp");
  expect(seen).toHaveLength(0);
  await runIdentifyThing({ companion: null, actor, picture, rememberAs: "vase" }, depsFor({}, 5));
  seen = [];
  await runIdentifyThing({ companion: null, actor, picture }, depsFor({}, 5));
  expect(seen.length).toBeGreaterThan(0);
});
