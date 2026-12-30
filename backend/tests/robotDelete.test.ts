import { beforeEach, describe, expect, test } from "bun:test";
import { websocket } from "hono/bun";
import { app } from "@/app";
import { db } from "@/db";
import { people } from "@/db/schema";
import { issueDeviceToken } from "@/lib/deviceTokens";
import { storeRobotCredential } from "@/lib/robotCredentials";
import { getRobotCheckin, getRobotUnitOnlineAt, recordRobotCheckin } from "@/lib/robotCheckin";
import { TestClient } from "./client";
import { resetDb } from "./reset-db";

beforeEach(() => resetDb());

describe("deleting a robot", () => {
  test("closes its speech-to-text socket (plan F19)", async () => {
    const owner = new TestClient();
    await owner.post("/api/auth/setup", { displayName: "Sage", secret: "correct horse" });
    expect((await owner.request("/api/settings", { method: "PUT", body: { scope: "household", key: "home.robots.enabled", value: true } })).status).toBe(200);
    const personId = db.select({ id: people.id }).from(people).get()!.id;
    const { token, deviceId } = issueDeviceToken(personId, "robot", "Rover", ["mic"]);
    storeRobotCredential(deviceId, "192.0.2.10", "pollen", "a-freshly-rotated-password");
    const robot = new TestClient();
    expect((await robot.post("/api/auth/devices/redeem", { token })).status).toBe(200);
    const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: app.fetch, websocket });
    try {
      const socket = new WebSocket(`ws://127.0.0.1:${server.port}/api/stt/stream`, { headers: { cookie: robot.getCookie()! } });
      const closed = new Promise<CloseEvent>((resolve) => socket.addEventListener("close", resolve, { once: true }));
      await new Promise<void>((resolve, reject) => { socket.onopen = () => resolve(); socket.onerror = () => reject(new Error("WebSocket handshake failed")); });
      expect((await owner.request(`/api/devices/${deviceId}`, { method: "DELETE" })).status).toBe(200);
      const event = await Promise.race([closed, new Promise<null>((resolve) => setTimeout(() => resolve(null), 2_000))]);
      expect(event?.code).toBe(4003);
    } finally {
      server.stop(true);
    }
  });

  test("closes its duplex socket and forgets its check-in (plan F19)", async () => {
    const owner = new TestClient();
    await owner.post("/api/auth/setup", { displayName: "Sage", secret: "correct horse" });
    const personId = db.select({ id: people.id }).from(people).get()!.id;
    expect((await owner.request("/api/settings", { method: "PUT", body: { scope: "household", key: "home.robots.enabled", value: true } })).status).toBe(200);
    const { token, deviceId } = issueDeviceToken(personId, "robot", "Rover", ["mic"]);
    storeRobotCredential(deviceId, "192.0.2.10", "pollen", "a-freshly-rotated-password");
    const robot = new TestClient();
    expect((await robot.post("/api/auth/devices/redeem", { token })).status).toBe(200);
    recordRobotCheckin(deviceId, { device_id: deviceId, board: "reachy", online: true, last_seen: new Date().toISOString(), connected_since: null, ip: null, firmware_version: null, bot_version: null } as Parameters<typeof recordRobotCheckin>[1], personId);
    const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: app.fetch, websocket });
    try {
      const socket = new WebSocket(`ws://127.0.0.1:${server.port}/api/voice/duplex`, { headers: { cookie: robot.getCookie()! } });
      const closed = new Promise<CloseEvent>((resolve) => socket.addEventListener("close", resolve, { once: true }));
      await new Promise<void>((resolve, reject) => { socket.onopen = () => resolve(); socket.onerror = () => reject(new Error("WebSocket handshake failed")); });
      expect((await owner.request(`/api/devices/${deviceId}`, { method: "DELETE" })).status).toBe(200);
      const event = await Promise.race([closed, new Promise<null>((resolve) => setTimeout(() => resolve(null), 2_000))]);
      expect(event?.code).toBe(4003);
      expect(getRobotCheckin(deviceId)).toBeNull();
      expect(getRobotUnitOnlineAt(deviceId)).toBeNull();
    } finally {
      server.stop(true);
    }
  });
});
