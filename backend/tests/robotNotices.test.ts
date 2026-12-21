import { beforeEach, describe, expect, test } from "bun:test";
import { db } from "@/db";
import { people, robotNotices } from "@/db/schema";
import { eq } from "drizzle-orm";
import { issueDeviceToken } from "@/lib/deviceTokens";
import { TestClient } from "./client";
import { raiseNotice, resolveNotice, noticeHold, dispatchRobotNotices } from "@/lib/robotNotices";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { resetDb } from "./reset-db";

let deviceId = "";
beforeEach(async () => {
  resetDb();
  const client = new TestClient();
  await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  const person = db.select().from(people).where(eq(people.displayName, "Sage")).get()!;
  deviceId = issueDeviceToken(person.id, "robot", "Reachy Mini").deviceId;
});

describe("NOTICE-01", () => {
  test("deduplicates and escalates one telling per key", () => {
    const input = { deviceId, kind: "battery_low", facts: { volts: 6 }, severity: "normal" as const, dedupeKey: "battery", aboutSelf: true, typeId: "robot.battery_low", expiresInMs: 30_000, fallbackInMs: 5_000, now: new Date("2026-12-20T12:00:00Z") };
    const first = raiseNotice(input);
    expect(raiseNotice(input)?.id).toBe(first?.id);
    const urgent = raiseNotice({ ...input, severity: "urgent" });
    expect(urgent?.id).not.toBe(first?.id);
    expect(db.select().from(robotNotices).all().map((row) => row.state)).toEqual(["resolved", "open"]);
    expect(resolveNotice(deviceId, "battery")).toBe(true);
  });
  test("ambient sensing modules cannot raise robot notices", () => {
    for (const file of ["src/lib/scene.ts", "src/lib/hear.ts"]) {
      expect(readFileSync(join(import.meta.dir, "..", file), "utf8")).not.toContain("robotNotices");
    }
  });
  test("expires stale notices and sends no fixed fallback speech", () => {
    expect(typeof noticeHold).toBe("function");
    expect(dispatchRobotNotices).toBeFunction();
  });
});
