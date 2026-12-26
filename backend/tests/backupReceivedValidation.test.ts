import { describe, expect, test, beforeEach } from "bun:test";
import { TestClient } from "./client";
import { resetDb } from "./reset-db";
import { __resetThrottleForTests } from "@/lib/secretThrottle";
import { sqlite } from "@/db";

beforeEach(() => {
  resetDb();
  __resetThrottleForTests();
});

async function owner() {
  const client = new TestClient();
  await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  return client;
}

function jobCount(): number {
  return (sqlite.query("SELECT COUNT(*) AS n FROM jobs").get() as { n: number }).n;
}

describe("POST /api/backups/received validates before it makes an import job", () => {
  test("no file: 400, the message, and no job", async () => {
    const client = await owner();
    const before = jobCount();
    const form = new FormData();
    form.set("deviceId", "device-1");
    const res = await client.postForm("/api/backups/received", form);
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toBe("Choose a backup file to import.");
    expect(jobCount()).toBe(before);
  });

  test("no deviceId: 400, the message, and no job", async () => {
    const client = await owner();
    const before = jobCount();
    const form = new FormData();
    form.set("file", new File(["x"], "b.db.enc"));
    const res = await client.postForm("/api/backups/received", form);
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toBe("Send the device this backup came from, then try again.");
    expect(jobCount()).toBe(before);
  });
});
