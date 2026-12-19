// PERCEPT-37: care notices from home sensors. A stove left on and a door left open are told once to the adult an admin named, and a door opened at
// night is told at once; a door opened in the daytime is not; a child gets nothing. The hub is a real process (its waits shortened to seconds with the
// hub's own environment settings); Home Assistant is a stand-in that speaks its websocket protocol and the test pushes the sensors.
import { afterEach, expect, test } from "bun:test";
import { FakeHomeAssistant, HomeProcess, zoneWhereItIs, type Session } from "./homeProcess";

let home: HomeProcess | undefined;
let ha: FakeHomeAssistant | undefined;
afterEach(async () => { ha?.stop(); await home?.destroy(); home = undefined; ha = undefined; });

/** The hour is where it is night (2) or day (12), the waits are 20 seconds, and an adult and a child are in the household. */
async function setup(hour: number): Promise<{ owner: Session; sessions: Record<string, Session> }> {
  ha = new FakeHomeAssistant();
  const zones = [hour, hour + 1, hour - 1, hour + 2, hour - 2].map((h) => ((h % 24) + 24) % 24);
  let zone: string | null = null;
  for (const h of zones) { try { zone = zoneWhereItIs(h); break; } catch { /* next */ } }
  if (!zone) throw new Error("no time zone near hour " + hour);
  home = await HomeProcess.boot({ TZ: zone, MAIPAI_CARE_STOVE_AFTER_MS: "20000", MAIPAI_CARE_DOOR_OPEN_AFTER_MS: "20000" });
  const owner = home.session();
  expect((await owner.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" })).status).toBe(201);
  const sessions: Record<string, Session> = { Sage: owner };
  const ids: Record<string, string> = {};
  for (const [name, role] of [["Marlow", "adult"], ["Rivet", "child"]] as const) {
    const secret = role === "child" ? undefined : "correcthorse";
    const res = await owner.post("/api/people", { displayName: name, role, ...(secret ? { secret } : {}) });
    expect(res.status, await res.clone().text()).toBe(201);
    ids[name] = ((await res.json()) as { id: string }).id;
    sessions[name] = home.session();
    const signIn = secret ? await sessions[name]!.post("/api/auth/verify-secret", { personId: ids[name], secret }) : await sessions[name]!.post("/api/auth/select", { personId: ids[name] });
    expect(signIn.status, await signIn.clone().text()).toBe(200);
  }
  for (const [key, value] of [["home.base_url", ha.url], ["home.access_token", "test-token"], ["care.door_sensors", "binary_sensor.front_door"], ["care.stove_sensors", "binary_sensor.stove"], ["care.recipients", ids["Marlow"]!], ["care.enabled", true]] as const) {
    const set = await owner.put("/api/settings", { scope: "household", key, value });
    expect(set.status, `${key}: ${await set.clone().text()}`).toBe(200);
  }
  const until = Date.now() + 90_000;                                   // the hub re-reads its care settings once a minute
  while (!ha.subscribed && Date.now() < until) await Bun.sleep(500);
  expect(ha.subscribed, "the hub never subscribed to the sensors").toBe(true);
  return { owner, sessions };
}

const count = async (session: Session, text: string, from = 0): Promise<number> => {
  const all = (await (await session.get("/api/notifications")).json()) as unknown[];
  return all.slice(from).filter((n) => JSON.stringify(n).includes(text)).length;
};
async function until(check: () => Promise<boolean>, ms: number): Promise<boolean> {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (await check()) return true; await Bun.sleep(1000); }
  return check();
}

test("at night: a door opened is told at once, a door left open and a stove left on are told once, a child gets nothing", async () => {
  const { sessions } = await setup(2);
  ha!.push("binary_sensor.front_door", "on");
  expect(await until(async () => (await count(sessions["Marlow"]!, "A door was opened at night.")) === 1, 30_000), "the night door notice never came").toBe(true);
  ha!.push("binary_sensor.stove", "on");
  expect(await until(async () => (await count(sessions["Marlow"]!, "A stove has been on for a long time.")) === 1, 120_000), "the stove notice never came").toBe(true);
  expect(await until(async () => (await count(sessions["Marlow"]!, "A door has been left open.")) === 1, 120_000), "the door left open notice never came").toBe(true);
  await Bun.sleep(65_000);                                             // a minute on: still once each
  expect(await count(sessions["Marlow"]!, "A stove has been on for a long time.")).toBe(1);
  expect(await count(sessions["Marlow"]!, "A door has been left open.")).toBe(1);
  expect(await count(sessions["Marlow"]!, "A door was opened at night.")).toBe(1);
  expect((await (await sessions["Rivet"]!.get("/api/notifications")).json()) as unknown[]).toEqual([]);
}, 600_000);

test("in the daytime a door opened and closed again says nothing", async () => {
  const { sessions } = await setup(12);
  ha!.push("binary_sensor.front_door", "on");
  await Bun.sleep(2_000);
  ha!.push("binary_sensor.front_door", "off");
  await Bun.sleep(40_000);
  expect(await count(sessions["Marlow"]!, "A door was opened at night.")).toBe(0);
  expect(await count(sessions["Marlow"]!, "A door has been left open.")).toBe(0);
}, 300_000);
