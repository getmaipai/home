// ROBOT-PULSE-01: the robot's stored status reaches the real turn context (contextNode) when a person asks about a robot,
// so a companion can say where it stands or why it went offline. Other turns carry nothing.
import { afterAll, beforeEach, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { TestClient } from "./client";
import { resetDb } from "./reset-db";
import { db } from "@/db";
import { people } from "@/db/schema";
import { issueDeviceToken } from "@/lib/deviceTokens";
import { __resetFamilyActivityForTests } from "@/lib/familyActivity";
import { noteRobotPulse, __restartRobotStatusForTests } from "@/lib/robotStatusHistory";
import { setHouseholdSettingValue } from "@/lib/settings";
import { contextNode } from "@/lib/turnMachine/nodes/context";
import { withTurnDefaults } from "./turnMachine/turnStateDefaults";
import type { PersonRow } from "@/types";

beforeEach(() => { resetDb(); __restartRobotStatusForTests(); setHouseholdSettingValue("home.robots.enabled", true); });
afterAll(() => { resetDb(); __restartRobotStatusForTests(); __resetFamilyActivityForTests(); });

async function ask(utterance: string): Promise<string | null> {
  const row = db.select().from(people).where(eq(people.displayName, "Sage")).get()! as PersonRow;
  const state = withTurnDefaults({ actor: row, surface: "chat", conversationId: "" } as never);
  const { output } = await contextNode(state, { utterance }, new AbortController().signal);
  return output.items.find((item) => item.id === "robot-status-history")?.text ?? null;
}

test("asking about a robot by name or as 'the robot' brings its status, and the room is never in it", async () => {
  const owner = new TestClient();
  expect((await owner.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" })).status).toBe(201);
  const row = db.select().from(people).where(eq(people.displayName, "Sage")).get()! as PersonRow;
  const { deviceId } = issueDeviceToken(row.id, "robot", "Cosmo");
  const now = Date.now();
  noteRobotPulse(deviceId, { seq: 0, ts: new Date(now).toISOString(), power: { source: "battery", decivolts: 72, flag: "ok" }, posture: "on_side", place: "room-3", activity: "talking" }, now);
  expect(await ask("What is the weather tomorrow?")).toBeNull();
  const online = await ask("Where is Cosmo?");
  expect(online).toContain("Cosmo is online, off its dock, lying on its side, on battery (7.2 volts).");
  expect(online).not.toContain("room-3");
  expect(online).not.toContain("talking");
  noteRobotPulse(deviceId, { seq: 1, ts: new Date(now).toISOString(), power: { source: "battery", decivolts: 60, flag: "critical" }, last_gasp: "critical_battery" }, now + 1_000);
  const offline = await ask("Why did the robot go offline?");
  expect(offline).toContain("Cosmo is offline since");
  expect(offline).toContain("its battery was critical");
});
