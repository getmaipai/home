// PERCEPT-43, rule I7: an admin adds a camera that Home Assistant exposes, and Home takes one picture when asked.
import { beforeEach, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { readdirSync } from "node:fs";
import { db } from "@/db";
import { people } from "@/db/schema";
import { dataDir } from "@/lib/paths";
import { __setCameraFetchForTests, addCamera, listCameras, pictureFrom, removeCamera } from "@/lib/perception/cameraSource";
import { setHouseholdSettingValue } from "@/lib/settings";
import { TestClient } from "../client";
import { resetDb } from "../reset-db";
import type { PersonRow } from "@/types";

const JPEG = new Uint8Array([0xff, 0xd8, 1, 2, 0xff, 0xd9]);
let asked: { url: string; auth: string | null }[] = [];
let reply: () => Response = () => new Response(JPEG, { headers: { "content-type": "image/jpeg" } });

beforeEach(() => {
  resetDb();
  asked = [];
  reply = () => new Response(JPEG, { headers: { "content-type": "image/jpeg" } });
  __setCameraFetchForTests(async (url, init) => { asked.push({ url, auth: new Headers(init?.headers).get("authorization") }); return reply(); });
});

async function household() {
  const client = new TestClient();
  expect((await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" })).status).toBe(201);
  const owner = db.select().from(people).where(eq(people.displayName, "Sage")).get()! as PersonRow;
  const person = async (name: string, role: string) => {
    const id = ((await (await client.post("/api/people", { displayName: name, role, secret: "adultpin1" })).json()) as { id: string }).id;
    return db.select().from(people).where(eq(people.id, id)).get()! as PersonRow;
  };
  setHouseholdSettingValue("home.base_url", "http://192.0.2.5:8123/");
  setHouseholdSettingValue("home.access_token", "test-token");
  return { owner, adult: await person("Marlow", "adult"), child: await person("Nova", "child") };
}

test("a non-admin cannot add a camera, and only a camera entity can be added", async () => {
  const { owner, adult, child } = await household();
  expect(addCamera(adult, "camera.hallway").ok).toBe(false);
  expect(addCamera(child, "camera.hallway").ok).toBe(false);
  expect(addCamera(owner, "switch.hallway").ok).toBe(false);
  expect(addCamera(owner, "camera.../etc").ok).toBe(false);
  expect(listCameras()).toEqual([]);
  expect(addCamera(owner, "camera.hallway").ok).toBe(true);
  expect(addCamera(owner, "camera.hallway").ok).toBe(true);
  expect(listCameras()).toEqual(["camera.hallway"]);
  expect(removeCamera(adult, "camera.hallway").ok).toBe(false);
  expect(removeCamera(owner, "camera.hallway").ok).toBe(true);
  expect(listCameras()).toEqual([]);
});

test("one picture on an ask, from an added camera, for an adult, and nothing written to disk", async () => {
  const { owner, adult, child } = await household();
  expect((await pictureFrom(adult, "camera.hallway")).ok).toBe(false);
  addCamera(owner, "camera.hallway");
  expect((await pictureFrom(child, "camera.hallway")).ok).toBe(false);
  expect(asked).toEqual([]);
  const before = readdirSync(dataDir, { recursive: true }).map(String).sort();
  const got = await pictureFrom(adult, "camera.hallway");
  expect(got.ok).toBe(true);
  if (!got.ok) return;
  expect(got.value.media).toBe("picture");
  expect(got.value.bytes).toEqual(JPEG);
  expect(got.value.can.see).toBe(true);
  expect(asked).toEqual([{ url: "http://192.0.2.5:8123/api/camera_proxy/camera.hallway", auth: "Bearer test-token" }]);
  expect(readdirSync(dataDir, { recursive: true }).map(String).sort()).toEqual(before);
});

test("a failed or odd answer says what to do", async () => {
  const { owner } = await household();
  addCamera(owner, "camera.hallway");
  for (const bad of [() => new Response("no", { status: 401 }), () => new Response("<html>", { headers: { "content-type": "text/html" } }), () => new Response(new Uint8Array(5 * 1024 * 1024), { headers: { "content-type": "image/jpeg" } })]) {
    reply = bad;
    const got = await pictureFrom(owner, "camera.hallway");
    expect(got.ok).toBe(false);
    if (!got.ok) expect(got.error).toContain("Home Assistant");
  }
});
