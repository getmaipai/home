// ROBOT-HIST-01: the real report routes feed the store, and an admin (or a diagnose key) reads status and history back.
import { beforeEach, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { app } from "@/app";
import { db } from "@/db";
import { people, robotStatusHistory } from "@/db/schema";
import { createApiKey } from "@/lib/apiKeys";
import { issueDeviceToken } from "@/lib/deviceTokens";
import { storeRobotCredential } from "@/lib/robotCredentials";
import { setHouseholdSettingValue } from "@/lib/settings";
import { invalidateSessionCacheForPerson } from "@/middleware/auth";
import { __restartRobotStatusForTests } from "@/lib/robotStatusHistory";
import { TestClient } from "../../tests/client";
import { resetDb } from "../../tests/reset-db";
import type { PersonRow } from "@/types";

beforeEach(() => { resetDb(); __restartRobotStatusForTests(); setHouseholdSettingValue("home.robots.enabled", true); });

async function owner(): Promise<{ client: TestClient; person: PersonRow }> {
  const client = new TestClient();
  expect((await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" })).status).toBe(201);
  return { client, person: db.select().from(people).where(eq(people.displayName, "Sage")).get() as PersonRow };
}
async function robotSession(personId: string, name = "Rivet"): Promise<{ client: TestClient; deviceId: string }> {
  const { token, deviceId } = issueDeviceToken(personId, "robot", name);
  storeRobotCredential(deviceId, "192.0.2.10", "pollen", "a-freshly-rotated-password");
  const client = new TestClient();
  expect((await client.post("/api/auth/devices/redeem", { token })).status).toBe(200);
  return { client, deviceId };
}
const lowFrame = { activity: "idle", muted: false, tracking: false, app_version: "0.60.0", power: { state: "low", volts: 6.6, warn_volts: 6.8, urgent_volts: 6.5, battery_level: 0.12 } };
/** The robot stopped reporting an hour ago and the hub restarted since: only the database remembers. */
function anHourPassesAndTheHubRestarts(): string {
  const then = new Date(Date.now() - 3_600_000).toISOString();
  db.update(robotStatusHistory).set({ at: then, seenUntil: then }).run();
  __restartRobotStatusForTests(Date.now() - 600_000);
  return then;
}
const withKey = (path: string, secret: string | null) =>
  app.request(new URL(path, "https://localhost"), { method: "GET", headers: { host: "localhost", ...(secret ? { authorization: `Bearer ${secret}` } : {}) } }, { server: { requestIP: () => ({ address: "127.0.0.1", family: "IPv4", port: 1 }) } });

test("a robot that reports is online, by id or by name", async () => {
  const { client, person } = await owner();
  const robot = await robotSession(person.id);
  expect((await robot.client.request("/api/devices/me/state", { method: "PUT", body: lowFrame })).status).toBe(204);
  for (const key of [robot.deviceId, "rivet"]) {
    const res = await client.get(`/api/devices/${key}/status`);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ device_id: robot.deviceId, name: "Rivet", online: true, reason_hint: null, agent_version: "0.60.0", power: { state: "low", volts: 6.6, low: true, battery_level: 0.12 } });
  }
});

test("an offline robot answers with last seen, last power and a reason hint, after a restart", async () => {
  const { client, person } = await owner();
  const robot = await robotSession(person.id);
  await robot.client.request("/api/devices/me/state", { method: "PUT", body: lowFrame });
  const then = anHourPassesAndTheHubRestarts();
  const status = await (await client.get(`/api/devices/${robot.deviceId}/status`)).json() as { online: boolean; last_seen: string; reason_hint: string; power: { volts: number } };
  expect(status).toMatchObject({ online: false, last_seen: then, power: { state: "low", volts: 6.6, low: true } });
  expect(status.reason_hint).toContain("last reading was low battery (6.6 volts, 12%)");
});

test("the body check-in route feeds the same history", async () => {
  const { client, person } = await owner();
  const robot = await robotSession(person.id);
  const checkin = { last_seen: new Date().toISOString(), online: true, battery_level: 55, charging: false, bot_version: "0.2.110", firmware_version: "1.4.0", activity: "awake" };
  expect((await robot.client.request("/api/devices/me/checkin", { method: "PUT", body: checkin })).status).toBe(204);
  expect((await robot.client.request("/api/devices/me/checkin", { method: "PUT", body: { ...checkin, charging: true } })).status).toBe(204);
  const history = await (await client.get(`/api/devices/${robot.deviceId}/history`)).json() as { keep_days: number; entries: { kind: string; power: { state: string }; agent_version: string }[] };
  expect(history.keep_days).toBe(30);
  expect(history.entries.map((row) => [row.kind, row.power.state])).toEqual([["online", "battery"], ["change", "plugged"]]);
  expect(history.entries[0]!.agent_version).toBe("0.2.110");
});

test("history takes since and limit, and says what is wrong with a bad one", async () => {
  const { client, person } = await owner();
  const robot = await robotSession(person.id);
  await robot.client.request("/api/devices/me/state", { method: "PUT", body: lowFrame });
  const future = new Date(Date.now() + 60_000).toISOString();
  expect(((await (await client.get(`/api/devices/${robot.deviceId}/history?since=${encodeURIComponent(future)}`)).json()) as { entries: unknown[] }).entries).toHaveLength(0);
  expect(((await (await client.get(`/api/devices/${robot.deviceId}/history?limit=1`)).json()) as { entries: unknown[] }).entries).toHaveLength(1);
  const bad = await client.get(`/api/devices/${robot.deviceId}/history?since=yesterday`);
  expect(bad.status).toBe(400);
  expect(((await bad.json()) as { error: string }).error).toContain("Send since as a time");
  expect((await client.get(`/api/devices/${robot.deviceId}/history?limit=0`)).status).toBe(400);
});

test("only an owner or admin may read it, and an unknown robot is a plain 404", async () => {
  const { client, person } = await owner();
  const robot = await robotSession(person.id);
  expect((await client.get("/api/devices/nobody/status")).status).toBe(404);
  expect((await client.get("/api/devices/nobody/history")).status).toBe(404);
  db.update(people).set({ role: "guest" }).where(eq(people.id, person.id)).run(); invalidateSessionCacheForPerson(person.id);
  expect((await client.get(`/api/devices/${robot.deviceId}/status`)).status).toBe(403);
  expect((await client.get(`/api/devices/${robot.deviceId}/history`)).status).toBe(403);
  expect((await new TestClient().get(`/api/devices/${robot.deviceId}/status`)).status).toBe(401);
});

test("a diagnose key reads the list, a status and a history; no key reads nothing", async () => {
  const { person } = await owner();
  const robot = await robotSession(person.id);
  await robot.client.request("/api/devices/me/state", { method: "PUT", body: lowFrame });
  anHourPassesAndTheHubRestarts();
  const { secret } = createApiKey(person, { name: "Diagnostics", scopes: ["diagnose"], expires_in_days: 7 });
  const list = await (await withKey("/api/operator/diagnose/robots", secret)).json() as { robots: { name: string; online: boolean }[] };
  expect(list.robots).toMatchObject([{ name: "Rivet", online: false }]);
  const status = await (await withKey("/api/operator/diagnose/robots/Rivet/status", secret)).json() as { reason_hint: string };
  expect(status.reason_hint).toContain("last reading was low battery");
  const history = await (await withKey("/api/operator/diagnose/robots/Rivet/history?limit=5", secret)).json() as { entries: unknown[] };
  expect(history.entries).toHaveLength(1);
  expect((await withKey("/api/operator/diagnose/robots/nobody/status", secret)).status).toBe(404);
  expect((await withKey("/api/operator/diagnose/robots/Rivet/status", null)).status).toBe(401);
});
