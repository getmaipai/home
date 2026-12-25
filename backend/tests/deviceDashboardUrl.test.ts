import { describe, expect, test, beforeEach } from "bun:test";
import { TestClient } from "./client";
import { resetDb } from "./reset-db";
import { issueDeviceToken } from "@/lib/deviceTokens";
import { parseDashboardUrl } from "@/lib/dashboardUrl";
import { getDeviceById } from "@/lib/devices";
import { db } from "@/db";
import { people } from "@/db/schema";
import { eq } from "drizzle-orm";
import { setHouseholdSettingValue } from "@/lib/settings";

beforeEach(() => { resetDb(); setHouseholdSettingValue("home.robots.enabled", true); });

async function owner() {
  const client = new TestClient();
  await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  const person = db.select().from(people).where(eq(people.displayName, "Sage")).get()!;
  return { client, personId: person.id };
}

describe("parseDashboardUrl", () => {
  test("keeps http and https, refuses everything else", () => {
    expect(parseDashboardUrl(" http://192.0.2.10:8650/ ")).toBe("http://192.0.2.10:8650/");
    expect(parseDashboardUrl("https://bot.example.com/status")).toBe("https://bot.example.com/status");
    for (const bad of ["javascript:alert(1)", "JaVaScript:alert(1)", "file:///etc/passwd", "data:text/html,x", "ftp://example.com", "//example.com", "example.com", "http://user:pw@example.com/", "", "   ", `http://example.com/${"a".repeat(200)}`, 5, null]) {
      expect(parseDashboardUrl(bad)).toBeNull();
    }
  });
});

describe("a device's dashboard address", () => {
  test("an admin sets it, it shows in the lists, and clearing removes it", async () => {
    const { client, personId } = await owner();
    const { deviceId } = issueDeviceToken(personId, "robot", "Reachy");
    const set = await client.request(`/api/devices/${deviceId}`, { method: "PATCH", body: { dashboard_url: "http://192.0.2.10:8650/" } });
    expect(set.status).toBe(200);
    expect(await set.json()).toMatchObject({ dashboard_url: "http://192.0.2.10:8650/" });
    const mine = await (await client.get("/api/devices?kind=robot")).json() as Array<{ id: string; dashboard_url?: string }>;
    expect(mine.find((d) => d.id === deviceId)?.dashboard_url).toBe("http://192.0.2.10:8650/");
    const household = await (await client.get("/api/devices/robots")).json() as Array<{ id: string; dashboard_url?: string }>;
    expect(household.find((d) => d.id === deviceId)?.dashboard_url).toBe("http://192.0.2.10:8650/");
    const cleared = await client.request(`/api/devices/${deviceId}`, { method: "PATCH", body: { dashboard_url: null } });
    expect(cleared.status).toBe(200);
    expect(getDeviceById(deviceId)?.dashboardUrl).toBeNull();
    const after = await (await client.get("/api/devices/robots")).json() as Array<{ id: string; dashboard_url?: string }>;
    expect(after.find((d) => d.id === deviceId)).not.toHaveProperty("dashboard_url");
  });

  test("the hub refuses javascript:, file: and over-long addresses and stores nothing", async () => {
    const { client, personId } = await owner();
    const { deviceId } = issueDeviceToken(personId, "robot", "Reachy");
    for (const bad of ["javascript:alert(1)", "file:///etc/passwd", "ftp://example.com", "not a url", `http://example.com/${"a".repeat(200)}`]) {
      const res = await client.request(`/api/devices/${deviceId}`, { method: "PATCH", body: { dashboard_url: bad } });
      expect(res.status).toBe(400);
    }
    expect(getDeviceById(deviceId)?.dashboardUrl).toBeNull();
  });

  test("a non-admin cannot set it and never sees it", async () => {
    const { client: admin, personId } = await owner();
    const { deviceId } = issueDeviceToken(personId, "robot", "Reachy");
    await admin.request(`/api/devices/${deviceId}`, { method: "PATCH", body: { dashboard_url: "http://192.0.2.10:8650/" } });
    const res = await admin.post("/api/people", { displayName: "Marlow", role: "adult", secret: "0000" });
    const row = await res.json() as { id: string };
    const adult = new TestClient();
    await adult.post("/api/auth/select", { personId: row.id });
    await adult.post("/api/auth/verify-secret", { personId: row.id, secret: "0000" });
    expect((await adult.request(`/api/devices/${deviceId}`, { method: "PATCH", body: { dashboard_url: "http://192.0.2.99/" } })).status).toBeGreaterThanOrEqual(400);
    const list = await adult.get("/api/devices/robots");
    expect(JSON.stringify(await list.json())).not.toContain("192.0.2.10");
    expect(getDeviceById(deviceId)?.dashboardUrl).toBe("http://192.0.2.10:8650/");
  });

  test("a robot reports its dashboard at check-in; a bad report is ignored", async () => {
    const { personId } = await owner();
    const { token, deviceId } = issueDeviceToken(personId, "robot", "Marlow", ["no_vendor_login"]);
    const bot = new TestClient();
    expect((await bot.post("/api/auth/devices/redeem", { token })).status).toBeLessThan(300);
    const base = { last_seen: new Date().toISOString(), online: true };
    expect((await bot.put("/api/devices/me/checkin", { ...base, dashboard_url: "http://192.0.2.10:8650/" })).status).toBe(204);
    expect(getDeviceById(deviceId)?.dashboardUrl).toBe("http://192.0.2.10:8650/");
    expect((await bot.put("/api/devices/me/checkin", { ...base, dashboard_url: "javascript:alert(1)" })).status).toBe(204);
    expect(getDeviceById(deviceId)?.dashboardUrl).toBe("http://192.0.2.10:8650/");
    // an absent report keeps it; an empty one (the robot's dashboard was stopped) clears it
    expect((await bot.put("/api/devices/me/checkin", base)).status).toBe(204);
    expect(getDeviceById(deviceId)?.dashboardUrl).toBe("http://192.0.2.10:8650/");
    expect((await bot.put("/api/devices/me/checkin", { ...base, dashboard_url: "" })).status).toBe(204);
    expect(getDeviceById(deviceId)?.dashboardUrl ?? null).toBeNull();
  });
});
