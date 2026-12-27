import { expect, test } from "bun:test";
import { captureFindFrame, armFindCapture, disarmFindCapture } from "@/lib/findCapture";

test("phase2 capture arms, omits person frames, and expires", () => {
  disarmFindCapture();
  armFindCapture(2, 1000);
  const pose = { yaw_deg: 1, pitch_deg: 2, body_yaw_deg: 0, settled: true };
  expect(captureFindFrame({ jpeg: new Uint8Array([1]), pose, person: true, now: 2000 })).toBe(false);
  expect(captureFindFrame({ jpeg: new Uint8Array([1]), pose, person: false, now: 122_000 })).toBe(false);
});

test("phase2 capture writes a picture with its pose under the data folder, and only an admin may arm it", async () => {
  const { existsSync, readdirSync } = await import("node:fs");
  const { join } = await import("node:path");
  const { dataDir } = await import("@/lib/paths");
  const dir = join(dataDir, "find-captures", "1970-01-01");
  const before = existsSync(dir) ? readdirSync(dir).length : 0;
  disarmFindCapture();
  armFindCapture(2, 1000);
  expect(captureFindFrame({ jpeg: new Uint8Array([1]), pose: { yaw_deg: 1, pitch_deg: 2, body_yaw_deg: 0, settled: true }, person: false, now: 2000 })).toBe(true);
  expect(readdirSync(dir).length).toBe(before + 2);
  disarmFindCapture();
  const { resetDb } = await import("../../tests/reset-db");
  const { TestClient } = await import("../../tests/client");
  resetDb();
  const stranger = new TestClient();
  expect((await stranger.post("/api/find-capture/arm", { minutes: 1 })).status).toBe(401);
  const owner = new TestClient();
  await owner.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  expect((await owner.post("/api/find-capture/arm", { minutes: 1 })).status).toBe(200);
  disarmFindCapture();
});
