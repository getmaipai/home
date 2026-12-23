// PROACT-06: the robot's "What it told you today" list and the household "do not tell me about this again".
import { beforeEach, describe, expect, test } from "bun:test";
import { TestClient } from "../client";
import { resetDb } from "../reset-db";
import { db } from "@/db";
import { people } from "@/db/schema";
import { eq } from "drizzle-orm";
import { issueDeviceToken } from "@/lib/deviceTokens";
import { ledgerFor, recordSaid } from "@/lib/proactive/ledger";

let owner: TestClient; let robot = "";
beforeEach(async () => {
  resetDb();
  owner = new TestClient();
  await owner.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  const id = db.select().from(people).where(eq(people.displayName, "Sage")).get()!.id;
  robot = issueDeviceToken(id, "robot", "Reachy Mini").deviceId;
});
const said = () => recordSaid({ deviceId: robot, source: "weather.severe", fingerprint: "vtec:A", stateKey: "s", tier: 2, telling: "first", intent: "heads_up", opener: "a b c d", label: "Flood warning", heard: true });

describe("proactive routes", () => {
  test("lists what it said today by label only, and an admin can end an item", async () => {
    said();
    const list = await (await owner.get(`/api/devices/${robot}/proactive`)).json() as { items: { label: string; dismissed: boolean; opener?: string }[] };
    expect(list.items).toHaveLength(1);
    expect(list.items[0]).toMatchObject({ label: "Flood warning", dismissed: false });
    expect(list.items[0]!.opener).toBeUndefined();
    const res = await owner.post(`/api/devices/${robot}/proactive/dismiss`, { fingerprint: "vtec:A" });
    expect(((await res.json()) as { ended: number }).ended).toBe(1);
    expect(ledgerFor(robot, "vtec:A")?.dismissed).toBe(true);
  });
  test("an unknown robot is a plain 404 and a visitor is refused", async () => {
    expect((await owner.get("/api/devices/nope/proactive")).status).toBe(404);
    expect((await new TestClient().get(`/api/devices/${robot}/proactive`)).status).toBeGreaterThanOrEqual(401);
  });
});
