import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { dataDir } from "@/lib/paths";
import { createHostedRobot } from "@/lib/devices";
import { setHouseholdSettingValue } from "@/lib/settings";
import { __setRobotHostRestartForTests, getRobotHostRecord, linkEnvironment, type HostRecord } from "@/lib/robotHost";
import { TestClient } from "./client";
import { resetDb } from "./reset-db";

const robotsDir = join(dataDir, "robots");
let deviceId = "";
let owner: TestClient;
let restarts: string[] = [];

beforeEach(async () => {
  resetDb();
  rmSync(robotsDir, { recursive: true, force: true });
  owner = new TestClient();
  const setup = await owner.post("/api/auth/setup", { displayName: "Owner", secret: "correcthorse" });
  const { person } = await setup.json() as { person: { id: string } };
  setHouseholdSettingValue("home.robots.enabled", true);
  const device = createHostedRobot("Test robot", person.id);
  deviceId = device.id;
  mkdirSync(join(robotsDir, deviceId), { recursive: true });
  writeFileSync(join(robotsDir, deviceId, "host.json"), JSON.stringify({ deviceId, label: device.name, personId: person.id, ports: { voice: 10001, avatar: 10002, vision: 10003 }, createdAt: new Date().toISOString() }));
  restarts = [];
  __setRobotHostRestartForTests(async (id) => { restarts.push(id); });
});

afterEach(() => { __setRobotHostRestartForTests(null); rmSync(robotsDir, { recursive: true, force: true }); });

const record = (devTools?: boolean): HostRecord => ({ deviceId: "device-devtools", label: "x", personId: "person-x", ports: { voice: 1, avatar: 2, vision: 3 }, createdAt: "2026-12-25T00:00:00.000Z", ...(devTools === undefined ? {} : { devTools }) });

test("the developer tools variable reaches a robot program only when its own switch is on", () => {
  expect(linkEnvironment(record())).toEqual({});
  expect(linkEnvironment(record(false))).toEqual({});
  expect(linkEnvironment(record(true))).toEqual({ MAIPAI_DEV_UNIT_TOOLS: "1" });
});

test("an admin turns developer tools on for one robot: it is saved, reported, and that robot's program restarts", async () => {
  const before = await (await owner.get(`/api/robots/hosts/${deviceId}/software`)).json() as { dev_tools: boolean; dev_tools_supported: boolean };
  expect(before.dev_tools).toBe(false);
  expect(before.dev_tools_supported).toBe(true);
  const on = await owner.put(`/api/robots/hosts/${deviceId}/dev-tools`, { enabled: true });
  expect(on.status).toBe(200);
  expect(await on.json()).toEqual({ enabled: true, restarted: true });
  expect(getRobotHostRecord(deviceId)?.devTools).toBe(true);
  expect(JSON.parse(readFileSync(join(robotsDir, deviceId, "host.json"), "utf8")).devTools).toBe(true);
  expect(restarts).toEqual([deviceId]);
  expect((await (await owner.get(`/api/robots/hosts/${deviceId}/software`)).json() as { dev_tools: boolean }).dev_tools).toBe(true);
  const same = await owner.put(`/api/robots/hosts/${deviceId}/dev-tools`, { enabled: true });
  expect(await same.json()).toEqual({ enabled: true, restarted: false });
  expect(restarts).toEqual([deviceId]);
  const off = await owner.put(`/api/robots/hosts/${deviceId}/dev-tools`, { enabled: false });
  expect(await off.json()).toEqual({ enabled: false, restarted: true });
  expect(getRobotHostRecord(deviceId)?.devTools).toBe(false);
});

test("developer tools cannot be switched without signing in, or for a robot Home does not host", async () => {
  expect((await new TestClient().put(`/api/robots/hosts/${deviceId}/dev-tools`, { enabled: true })).status).toBe(401);
  expect((await owner.put(`/api/robots/hosts/device-nothere/dev-tools`, { enabled: true })).status).toBe(404);
  expect(getRobotHostRecord(deviceId)?.devTools).toBeUndefined();
  expect(restarts).toEqual([]);
});

test("a gateway robot is not offered the switch, and a request for it says why", async () => {
  const path = join(robotsDir, deviceId, "host.json");
  writeFileSync(path, JSON.stringify({ ...JSON.parse(readFileSync(path, "utf8")), serve: "gateway" }));
  const software = await (await owner.get(`/api/robots/hosts/${deviceId}/software`)).json() as { dev_tools_supported: boolean };
  expect(software.dev_tools_supported).toBe(false);
  const refused = await owner.put(`/api/robots/hosts/${deviceId}/dev-tools`, { enabled: true });
  expect(refused.status).toBe(400);
  expect((await refused.json() as { error: string }).error).toContain("Developer tools cannot be switched");
  expect(restarts).toEqual([]);
});
