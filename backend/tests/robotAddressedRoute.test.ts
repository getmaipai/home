import { beforeEach, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { people } from "@/db/schema";
import { issueDeviceToken } from "@/lib/deviceTokens";
import { labelRecordedDecision, recordDecision, tunedOffsetMs } from "@/lib/robotAddressedLog";
import { setHouseholdSettingValue, setValue } from "@/lib/settings";
import type { PersonRow } from "@/types";
import { TestClient } from "./client";
import { resetDb } from "./reset-db";

beforeEach(() => { resetDb(); setHouseholdSettingValue("home.robots.enabled", true); });

async function admin(): Promise<{ client: TestClient; personId: string }> {
  const client = new TestClient();
  await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  return { client, personId: db.select().from(people).where(eq(people.displayName, "Sage")).get()!.id };
}

describe("talk timing counts for a robot", () => {
  test("an admin reads false replies and misses per day, and can reset the tuning", async () => {
    const { client, personId } = await admin();
    const robot = issueDeviceToken(personId, "robot", "Reachy");
    const owner = db.select().from(people).where(eq(people.id, personId)).get()! as PersonRow;
    expect(setValue(owner, `device:${robot.deviceId}`, "robot.addressed_self_tune", false).ok).toBe(true);
    const now = Date.now();
    const mk = (reason: string, step: "answer" | "ignore", offset: number) =>
      recordDecision({ deviceId: robot.deviceId, nowMs: now - offset, step, reason, cues: [], judged: false, decisionMs: 1, followUpMs: 8000 });
    labelRecordedDecision(mk("follow_up", "answer", 3000), "false_reply", now);
    labelRecordedDecision(mk("judge_unsure", "ignore", 2000), "miss", now);
    labelRecordedDecision(mk("judge_unsure", "ignore", 1000), "miss", now);

    const res = await client.get(`/api/devices/robots/${robot.deviceId}/talk-timing`);
    expect(res.status).toBe(200);
    const body = await res.json() as { days: { decisions: number; falseReplies: number; misses: number }[]; followUpOffsetMs: number; selfTune: boolean };
    expect(body.days.reduce((n, d) => n + d.falseReplies, 0)).toBe(1);
    expect(body.days.reduce((n, d) => n + d.misses, 0)).toBe(2);
    expect(body.followUpOffsetMs).toBe(150);
    expect(body.selfTune).toBe(false);

    const reset = await client.post(`/api/devices/robots/${robot.deviceId}/talk-timing/reset`, {});
    expect(reset.status).toBe(200);
    expect(tunedOffsetMs(robot.deviceId)).toBe(0);
  });

  test("a robot that does not exist is a plain 404", async () => {
    const { client } = await admin();
    expect((await client.get("/api/devices/robots/nope/talk-timing")).status).toBe(404);
  });

  test("a signed-out caller gets nothing", async () => {
    expect((await new TestClient().get("/api/devices/robots/x/talk-timing")).status).toBe(401);
  });
});
