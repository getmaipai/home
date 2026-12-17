// PERCEPT-44, rule I7: an adult can ask an added PTZ camera to turn. Only on an ask, only a listed camera, one step, nothing else moves.
import { beforeEach, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { people } from "@/db/schema";
import { addCamera, __setCameraFetchForTests } from "@/lib/perception/cameraSource";
import { aimCamera } from "@/lib/perception/ptzAim";
import { setHouseholdSettingValue } from "@/lib/settings";
import { TestClient } from "../client";
import { resetDb } from "../reset-db";
import type { PersonRow } from "@/types";

let asked: { url: string; method: string; auth: string | null; body: unknown }[] = [];
let status = 200;

beforeEach(() => {
  resetDb();
  asked = [];
  status = 200;
  __setCameraFetchForTests(async (url, init) => {
    asked.push({ url, method: init?.method ?? "GET", auth: new Headers(init?.headers).get("authorization"), body: JSON.parse(String(init?.body ?? "null")) });
    return new Response("[]", { status });
  });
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
  expect(addCamera(owner, "camera.hallway").ok).toBe(true);
  return { owner, adult: await person("Marlow", "adult"), child: await person("Nova", "child") };
}

test("an adult turns a listed camera one step through onvif.ptz", async () => {
  const { adult } = await household();
  expect(await aimCamera(adult, "camera.hallway", "left")).toEqual({ ok: true });
  expect(asked).toEqual([{ url: "http://192.0.2.5:8123/api/services/onvif/ptz", method: "POST", auth: "Bearer test-token", body: { entity_id: "camera.hallway", pan: "LEFT", move_mode: "RelativeMove" } }]);
  await aimCamera(adult, "camera.hallway", "up");
  await aimCamera(adult, "camera.hallway", "zoom_in");
  expect(asked[1]!.body).toEqual({ entity_id: "camera.hallway", tilt: "UP", move_mode: "RelativeMove" });
  expect(asked[2]!.body).toEqual({ entity_id: "camera.hallway", zoom: "ZOOM_IN", move_mode: "RelativeMove" });
});

test("a child, an unlisted camera and an unknown direction move nothing", async () => {
  const { adult, child } = await household();
  expect((await aimCamera(child, "camera.hallway", "left")).ok).toBe(false);
  expect((await aimCamera(adult, "camera.garage", "left")).ok).toBe(false);
  expect((await aimCamera(adult, "camera.hallway", "spin" as never)).ok).toBe(false);
  expect(asked).toEqual([]);
});

test("a camera that cannot turn says what to do", async () => {
  const { adult } = await household();
  status = 400;
  const result = await aimCamera(adult, "camera.hallway", "right");
  expect(result.ok).toBe(false);
  expect(result.ok === false && result.error).toContain("camera.hallway");
});
