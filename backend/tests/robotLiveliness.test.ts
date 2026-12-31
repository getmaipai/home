import { beforeEach, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { people } from "@/db/schema";
import { deviceCommandWebSocket } from "@/lib/deviceCommands";
import { issueDeviceToken } from "@/lib/deviceTokens";
import { __resetSettingsCacheForTests, setHouseholdSettingValue } from "@/lib/settings";
import { TestClient } from "./client";
import { resetDb } from "./reset-db";

beforeEach(() => { resetDb(); __resetSettingsCacheForTests(); });

function connect(id: string): Record<string, unknown>[] {
  const values: Record<string, unknown>[] = [];
  const ws = { readyState: 1, send: (raw: string) => { const event = JSON.parse(raw); if (event.kind === "settings_changed") values.push(event.payload.values); }, close: () => {} };
  deviceCommandWebSocket(id).onOpen!(new Event("open"), ws as never);
  return values;
}

describe("robot liveliness", () => {
  test("a stored level reaches the robot at once and again when it reconnects (plan P60)", async () => {
    const client = new TestClient();
    await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
    const owner = db.select().from(people).where(eq(people.displayName, "Sage")).get()!;
    setHouseholdSettingValue("home.robots.enabled", true);
    const robot = issueDeviceToken(owner.id, "robot", "Reachy Mini").deviceId;
    const live = connect(robot);

    expect((await client.put("/api/settings", { scope: `device:${robot}`, key: "robot.liveliness", value: "still" })).status).toBe(200);
    expect(live.at(-1)).toEqual({ "robot.liveliness": "still" });
    expect((await client.put("/api/settings", { scope: `device:${robot}`, key: "robot.liveliness", value: "frantic" })).status).toBe(400);

    expect(connect(robot).some((v) => v["robot.liveliness"] === "still")).toBe(true);
  });
});
