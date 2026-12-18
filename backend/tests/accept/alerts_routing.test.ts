// G11: a door opened at night reaches only the adult an admin named; the other adult and the child get nothing. The real hub runs as its own
// process; Home Assistant is a stand-in that speaks its websocket protocol and the test pushes the sensor change.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { FakeHomeAssistant, HomeProcess, zoneWhereItIs, type Session } from "./homeProcess";

let home: HomeProcess;
let ha: FakeHomeAssistant;
const sessions: Record<string, Session> = {};
const ids: Record<string, string> = {};

async function person(owner: Session, name: string, role: string) {
  const secret = role === "child" ? undefined : "correcthorse";
  const res = await owner.post("/api/people", { displayName: name, role, ...(secret ? { secret } : {}) });
  expect(res.status, await res.clone().text()).toBe(201);
  const body = (await res.json()) as { id: string };
  ids[name] = body.id;
  sessions[name] = home.session();
  const signIn = secret ? await sessions[name]!.post("/api/auth/verify-secret", { personId: body.id, secret }) : await sessions[name]!.post("/api/auth/select", { personId: body.id });
  expect(signIn.status, await signIn.clone().text()).toBe(200);
}

beforeAll(async () => {
  ha = new FakeHomeAssistant();
  home = await HomeProcess.boot({ TZ: zoneWhereItIs(23) });          // 23:00 where the hub thinks it is: night
  const owner = home.session();
  expect((await owner.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" })).status).toBe(201);
  await person(owner, "Marlow", "adult");
  await person(owner, "Pippa", "adult");
  await person(owner, "Rivet", "child");
  sessions["Sage"] = owner;
  const set = async (key: string, value: unknown) => expect((await owner.put("/api/settings", { scope: "household", key, value })).status).toBe(200);
  await set("home.base_url", ha.url);
  await set("home.access_token", "test-token");
  await set("care.door_sensors", "binary_sensor.front_door");
  await set("care.recipients", ids["Marlow"]);
  await set("care.enabled", true);
}, 180_000);

afterAll(async () => { ha?.stop(); await home?.destroy(); });

test("a door opened at night reaches only the adult an admin named", async () => {
  const until = Date.now() + 90_000;                                  // the hub re-reads its care settings once a minute
  while (!ha.subscribed && Date.now() < until) await Bun.sleep(500);
  expect(ha.subscribed).toBe(true);
  ha.push("binary_sensor.front_door", "on");
  const notices = async (name: string) => ((await (await sessions[name]!.get("/api/notifications")).json()) as Array<{ text?: string; body?: string }>);
  const until2 = Date.now() + 20_000;
  while ((await notices("Marlow")).length === 0 && Date.now() < until2) await Bun.sleep(500);
  const named = await notices("Marlow");
  expect(JSON.stringify(named)).toContain("A door was opened at night");
  expect(await notices("Pippa")).toEqual([]);
  expect(await notices("Rivet")).toEqual([]);
}, 240_000);
