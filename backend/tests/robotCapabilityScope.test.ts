import { beforeEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { db } from "@/db";
import { devices } from "@/db/schema";
import { people } from "@/db/schema";
import { robotSessionMayReach } from "@/middleware/auth";
import { newPersonId } from "@/lib/id";
import { nextHlc } from "@/lib/hlc";
import { resetDb } from "./reset-db";

const network = JSON.parse(readFileSync(join(import.meta.dir, "../node_modules/@maipai/spec/vocab/robot-network.json"), "utf8")) as {
  routes: Array<{ method: string; path: string; grant: string; pairingGroup?: string }>;
};
const migration = readFileSync(join(import.meta.dir, "../src/db/migrations/0268_robot_capability_scope.sql"), "utf8");
const backfill = readFileSync(join(import.meta.dir, "../src/db/migrations/0270_robot_capability_backfill.sql"), "utf8");

beforeEach(resetDb);

describe("robot capability scope", () => {
  test("every StackChan route in the spec vocabulary (28 at first, more as the spec grows) is reachable with its migrated capabilities", () => {
    const capabilities = ["mic", "speaker", "screen", "camera"];
    expect(network.routes.length).toBeGreaterThanOrEqual(28);
    // Pairing and enrollment routes are admitted by their own rules, never by a robot session (plan C6).
    for (const route of network.routes.filter((r) => r.pairingGroup !== "pairing" && r.pairingGroup !== "enrollment")) {
      const path = route.path.replace(/\/\?$/, "").replace(/\/$/, "").replace(/\(\?:\/app\.bin\)\?/, "").replace(/\[A-Za-z0-9_-\]\{1,64\}/, "survey-1").replace("(frame|finish)", "frame");
      expect(robotSessionMayReach(route.method, path, capabilities), `${route.method} ${route.path}`).toBe(true);
    }
  });

  test("additional announced capabilities do not grant routes", () => {
    expect(robotSessionMayReach("GET", "/api/settings", ["mic", "speaker", "camera", "admin"])).toBe(false);
    expect(robotSessionMayReach("POST", "/api/devices/me/hands", ["mic", "speaker", "camera"])).toBe(true);
  });

  test("migration 0267 can run twice without changing the resulting rows", () => {
    const personId = newPersonId();
    const now = new Date().toISOString();
    db.insert(people).values({ id: personId, displayName: "Sage", role: "owner", avatarSeed: personId, source: "hub", createdAt: now, updatedAt: now, hlc: nextHlc() }).run();
    db.insert(devices).values([
      { id: "legacy", personId, kind: "robot", name: "Legacy", capabilities: '["no_vendor_login"]', createdAt: now, updatedAt: now, hlc: nextHlc() },
      { id: "already", personId, kind: "robot", name: "Already", capabilities: '["no_vendor_login","camera"]', createdAt: now, updatedAt: now, hlc: nextHlc() },
      { id: "other", personId, kind: "tv", name: "TV", capabilities: '["no_vendor_login"]', createdAt: now, updatedAt: now, hlc: nextHlc() },
    ]).run();
    const statements = migration.split("--> statement-breakpoint").map((part) => part.trim()).filter(Boolean);
    for (const sql of statements) db.run(sql);
    const once = db.select({ id: devices.id, capabilities: devices.capabilities }).from(devices).all();
    for (const sql of statements) db.run(sql);
    expect(db.select({ id: devices.id, capabilities: devices.capabilities }).from(devices).all()).toEqual(once);
    expect(once.find((row) => row.id === "legacy")?.capabilities).toBe('["no_vendor_login","mic","speaker","screen","camera"]');
  });

  test("migration 0270 gives every already-paired robot with no capabilities the grants its routes need, once", () => {
    const personId = newPersonId();
    const now = new Date().toISOString();
    db.insert(people).values({ id: personId, displayName: "Sage", role: "owner", avatarSeed: personId, source: "hub", createdAt: now, updatedAt: now, hlc: nextHlc() }).run();
    db.insert(devices).values([
      { id: "reachy", personId, kind: "robot", name: "Reachy", capabilities: "[]", createdAt: now, updatedAt: now, hlc: nextHlc() },
      { id: "scoped", personId, kind: "robot", name: "Scoped", capabilities: '["camera"]', createdAt: now, updatedAt: now, hlc: nextHlc() },
      { id: "tv", personId, kind: "tv", name: "TV", capabilities: "[]", createdAt: now, updatedAt: now, hlc: nextHlc() },
    ]).run();
    for (const sql of backfill.split("--> statement-breakpoint").map((part) => part.trim()).filter(Boolean)) db.run(sql);
    const once = db.select({ id: devices.id, capabilities: devices.capabilities }).from(devices).all();
    for (const sql of backfill.split("--> statement-breakpoint").map((part) => part.trim()).filter(Boolean)) db.run(sql);
    expect(db.select({ id: devices.id, capabilities: devices.capabilities }).from(devices).all()).toEqual(once);
    expect(once.find((row) => row.id === "reachy")?.capabilities).toBe('["mic","speaker","screen","camera"]');
    expect(once.find((row) => row.id === "scoped")?.capabilities).toBe('["camera"]');
    expect(once.find((row) => row.id === "tv")?.capabilities).toBe("[]");
  });
});
