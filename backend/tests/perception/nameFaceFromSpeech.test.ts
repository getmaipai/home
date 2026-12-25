// PM-R2: "this is my sister Sam", said with exactly one unnamed face in view, names that face, makes a guest Sam, and stores the relation.
// Synthetic vectors only. Drives recognizeFaces (the real frame path) and hearIntroduction (the real speech path).
import { beforeEach, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { biometricPrints, people, relationships } from "@/db/schema";
import type { Face } from "@/lib/pictures/likeness/faces";
import { __setFaceModelForTests, recognizeFaces } from "@/lib/robotFaces";
import { __resetSeenBeforeForTests } from "@/lib/perception/seenBefore";
import { hearIntroduction } from "@/lib/perception/nameFromSpeech";
import { __resetSettingsCacheForTests, setHouseholdSettingValue, setValue } from "@/lib/settings";
import { TestClient } from "../client";
import { resetDb } from "../reset-db";
import type { PersonRow } from "@/types";

const vec = (hot: number) => Float32Array.from({ length: 128 }, (_, i) => (i === hot ? 1 : 0));
const box = (x: number): Face => ({ bbox: [x, 0, x + 16, 16], rightEye: [x + 4, 6], leftEye: [x + 12, 6], nose: [x + 8, 10], rightMouth: [x + 5, 13], leftMouth: [x + 11, 13], score: 0.9 });
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xd9]);
const DEVICE = "device-name-from-speech";

let owner: PersonRow;
let client: TestClient;
let faces: Array<{ face: Face; vector: Float32Array }> = [];

async function seeFaces(...hots: number[]) {
  faces = hots.map((hot, i) => ({ face: box(i * 40), vector: vec(hot) }));
  __setFaceModelForTests({ toPng: async (b) => b, detect: async () => faces.map((f) => f.face), embed: async (_png, face) => faces.find((f) => f.face === face)!.vector });
  await recognizeFaces(JPEG, DEVICE);
}

const guest = (name: string) => db.select().from(people).where(eq(people.displayName, name)).get() as PersonRow | undefined;
const liveRelations = () => db.select().from(relationships).all().filter((row) => row.deletedAt === null);

beforeEach(async () => {
  resetDb();
  __resetSeenBeforeForTests();
  client = new TestClient();
  expect((await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" })).status).toBe(201);
  owner = db.select().from(people).where(eq(people.displayName, "Sage")).get()! as PersonRow;
  expect(setValue(owner, `device:${DEVICE}`, "robot.perception.seen_before", true).ok).toBe(true);
  expect(setHouseholdSettingValue("people.learn_at_home", true).ok).toBe(true);
  __resetSettingsCacheForTests();
});

describe("hearIntroduction", () => {
  test("one unnamed face in view: the face gets a guest Sam, the relation is stored, and the next look names her", async () => {
    await seeFaces(1);
    const heard = hearIntroduction({ deviceId: DEVICE, text: "This is my sister Sam.", actor: owner, companion: null, now: Date.now() });
    expect(heard).toMatchObject({ kind: "named", name: "Sam", relation: "sister" });
    const sam = guest("Sam")!;
    expect(sam.role).toBe("guest");
    const prints = db.select().from(biometricPrints).all().filter((row) => row.deletedAt === null && row.modality === "face");
    expect(prints.map((row) => row.personId)).toEqual([sam.id]);
    expect(liveRelations().every((row) => row.type === "sibling_of" && row.source === "stated" && row.statedByPersonId === owner.id)).toBe(true);
    expect(liveRelations().length).toBeGreaterThanOrEqual(1);
    // The same face, seen again, is Sam now.
    const again = await recognizeFaces(JPEG, DEVICE);
    expect(again.names).toEqual([{ personId: sam.id, name: "Sam" }]);
  });

  test("a plain 'this is Sam' names the face and stores no relation", async () => {
    await seeFaces(2);
    expect(hearIntroduction({ deviceId: DEVICE, text: "This is Sam.", actor: owner, companion: null, now: Date.now() })).toMatchObject({ kind: "named", name: "Sam" });
    expect(liveRelations()).toEqual([]);
  });

  test("two unnamed faces in view name nobody", async () => {
    await seeFaces(1, 2);
    expect(hearIntroduction({ deviceId: DEVICE, text: "This is my sister Sam.", actor: owner, companion: null, now: Date.now() })).toBeNull();
    expect(guest("Sam")).toBeUndefined();
  });

  test("a face last seen two minutes ago names nobody", async () => {
    await seeFaces(1);
    expect(hearIntroduction({ deviceId: DEVICE, text: "This is my sister Sam.", actor: owner, companion: null, now: Date.now() + 120_000 })).toBeNull();
    expect(guest("Sam")).toBeUndefined();
  });

  test("with the learning switch off nothing is stored", async () => {
    await seeFaces(1);
    expect(setHouseholdSettingValue("people.learn_at_home", false).ok).toBe(true);
    __resetSettingsCacheForTests();
    expect(hearIntroduction({ deviceId: DEVICE, text: "This is my sister Sam.", actor: owner, companion: null, now: Date.now() })).toBeNull();
    expect(guest("Sam")).toBeUndefined();
    expect(liveRelations()).toEqual([]);
  });

  test("a child's turn never names a face", async () => {
    await seeFaces(1);
    const kid = (await (await client.post("/api/people", { displayName: "Rin", role: "child", secret: "adultpin1" })).json()) as { id: string };
    const child = db.select().from(people).where(eq(people.id, kid.id)).get()! as PersonRow;
    expect(hearIntroduction({ deviceId: DEVICE, text: "This is my sister Sam.", actor: child, companion: null, now: Date.now() })).toBeNull();
    expect(guest("Sam")).toBeUndefined();
  });
});
