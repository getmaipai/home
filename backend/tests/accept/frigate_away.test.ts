// PERCEPT-46: a person seen by a listed camera while the away watch is on becomes one notice to the adult an admin named, and a child gets nothing.
// A second sighting of the same visit is not told again; with the away watch off nothing is sent. The hub is a real process; Home Assistant is a
// stand-in that speaks its websocket protocol and the test pushes the camera's person sensor.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { FakeHomeAssistant, HomeProcess, type Session } from "./homeProcess";

let home: HomeProcess;
let ha: FakeHomeAssistant;
let owner: Session;
const sessions: Record<string, Session> = {};
const ids: Record<string, string> = {};

async function person(name: string, role: string) {
  const secret = role === "child" ? undefined : "correcthorse";
  const res = await owner.post("/api/people", { displayName: name, role, ...(secret ? { secret } : {}) });
  expect(res.status, await res.clone().text()).toBe(201);
  ids[name] = ((await res.json()) as { id: string }).id;
  sessions[name] = home.session();
  const signIn = secret ? await sessions[name]!.post("/api/auth/verify-secret", { personId: ids[name], secret }) : await sessions[name]!.post("/api/auth/select", { personId: ids[name] });
  expect(signIn.status, await signIn.clone().text()).toBe(200);
}
const set = async (key: string, value: unknown) => expect((await owner.put("/api/settings", { scope: "household", key, value })).status).toBe(200);
const notices = async (name: string) => ((await (await sessions[name]!.get("/api/notifications")).json()) as unknown[]);
const seen = async (name: string) => (await notices(name) as Array<{ id?: string }>).filter((n) => JSON.stringify(n).includes("A person was seen at home.")).length;

beforeAll(async () => {
  ha = new FakeHomeAssistant();
  home = await HomeProcess.boot();
  owner = home.session();
  expect((await owner.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" })).status).toBe(201);
  sessions["Sage"] = owner;
  await person("Marlow", "adult");
  await person("Rivet", "child");
  await set("home.base_url", ha.url);
  await set("home.access_token", "test-token");
  await set("care.person_sensors", "binary_sensor.porch_person");
  await set("care.recipients", ids["Marlow"]);
  await set("care.away_watch", true);
  await set("care.enabled", true);
}, 180_000);

afterAll(async () => { ha?.stop(); await home?.destroy(); });

test("a person seen at the porch while away reaches the named adult once, and no child", async () => {
  const until = Date.now() + 90_000;                                  // the hub re-reads its care settings once a minute
  while (!ha.subscribed && Date.now() < until) await Bun.sleep(500);
  expect(ha.subscribed).toBe(true);
  ha.push("binary_sensor.porch_person", "on");
  const until2 = Date.now() + 20_000;
  while ((await seen("Marlow")) === 0 && Date.now() < until2) await Bun.sleep(500);
  expect(await seen("Marlow")).toBe(1);
  ha.push("binary_sensor.porch_person", "on");                        // the same visit again: still one notice
  await Bun.sleep(3_000);
  expect(await seen("Marlow")).toBe(1);
  expect(await notices("Rivet")).toEqual([]);
}, 240_000);
