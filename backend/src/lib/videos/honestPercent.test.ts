import { describe, expect, test } from "bun:test";
import { __setVideoEstimateClockForTests, honestVideoPercent } from "./jobs";
import { people, videoJobs } from "@/db/schema";
import { db } from "@/db";
import { resetDb } from "../../../tests/reset-db";
import { TestClient } from "../../../tests/client";
import { eq } from "drizzle-orm";
import { __setTypicalRunClockForTests } from "./estimate";

describe("honestVideoPercent", () => {
  test("a queued clip keeps the reported figure", () => {
    expect(honestVideoPercent("q1", "queued", 0)).toBe(0);
  });
  test("a running clip the Stack reports at 0 moves by elapsed time and stops at 90", () => {
    let now = Date.now();
    __setVideoEstimateClockForTests(() => now);
    expect(honestVideoPercent("r1", "running", 0)).toBe(1);
    now += 70_000;
    expect(honestVideoPercent("r1", "running", 0)).toBe(50);
    now += 10 * 60_000;
    expect(honestVideoPercent("r1", "running", 0)).toBe(90);
    __setVideoEstimateClockForTests(null);
  });
  test("a real figure from the Stack always wins", () => {
    expect(honestVideoPercent("r2", "running", 37.4)).toBe(37);
    expect(honestVideoPercent("r2", "running", 100)).toBe(99);
  });

  test("uses this home's measured time for the same tier and length", async () => {
    resetDb();
    let now = Date.now();
    __setTypicalRunClockForTests(() => now);
    const createdAt = new Date(now - 360_000).toISOString();
    const updatedAt = new Date(now).toISOString();
    const client = new TestClient();
    await client.post("/api/auth/setup", { displayName: "sage", secret: "correcthorse" });
    const owner = db.select().from(people).where(eq(people.displayName, "sage")).get()!;
    for (let i = 0; i < 3; i += 1) {
      db.insert(videoJobs).values({ id: `estimate-${i}`, personId: owner.id, kind: "generate", state: "done", percent: 100,
        prompt: "Clip", request: JSON.stringify({ seconds: 6, tier: "max" }), files: "[]", createdAt, updatedAt, hlc: `1:0:person${i}` }).run();
    }
    __setVideoEstimateClockForTests(() => now);
    expect(honestVideoPercent("measured-max", "running", 0, { tier: "max", seconds: 6 })).toBe(1);
    now += 180_000;
    expect(honestVideoPercent("measured-max", "running", 0, { tier: "max", seconds: 6 })).toBe(50);
    __setVideoEstimateClockForTests(null);
    __setTypicalRunClockForTests(null);
  });

  test("keeps the old estimate when this home has too few matching clips", () => {
    resetDb();
    let now = Date.now();
    __setTypicalRunClockForTests(() => now);
    __setVideoEstimateClockForTests(() => now);
    expect(honestVideoPercent("fallback", "running", 0, { tier: "max", seconds: 6 })).toBe(1);
    now += 70_000;
    expect(honestVideoPercent("fallback", "running", 0, { tier: "max", seconds: 6 })).toBe(50);
    __setVideoEstimateClockForTests(null);
    __setTypicalRunClockForTests(null);
  });
});
