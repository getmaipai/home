import { beforeEach, expect, test } from "bun:test";
import { unpromptedAllowed } from "@/lib/unpromptedDial";
import { resetDb } from "./reset-db";
import { db } from "@/db";
import { people } from "@/db/schema";
import { TestClient } from "./client";
import { trigger, listPending } from "@/lib/notifications";
import { setValue } from "@/lib/settings";
import { answerRobotOffer, createRobotOffer, dispatchRobotOffers } from "@/lib/robotOffers";
import { issueDeviceToken } from "@/lib/deviceTokens";
import { setHouseholdSettingValue } from "@/lib/settings";
import { registerPackageNotificationTypes } from "@/lib/notificationTypes";

// Delivery categories exercised by the outbound boundaries. Requested
// reminders are deliberately separate from unsolicited suggestions.
beforeEach(() => resetDb());

async function person() {
  const client = new TestClient();
  await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  const row = db.select().from(people).all()[0]!;
  setHouseholdSettingValue("robot.initiative.tiers_spoken", "all");
  return { client, row };
}

test("unprompted levels map to each real delivery category", () => {
  const levels = ["off", "quiet", "normal", "chatty"] as const;
  const kinds = ["requested", "update", "suggestion", "checkin"] as const;
  const expected: boolean[][] = [
    [true, false, false, false],
    [true, true, false, false],
    [true, true, true, false],
    [true, true, true, true],
  ];
  levels.forEach((level, i) => kinds.forEach((kind, j) => expect(unpromptedAllowed(level, kind)).toBe(expected[i]![j]!)));
});

test("a reminder explicitly requested by the person remains deliverable at Off", () => {
  expect(unpromptedAllowed("off", "requested")).toBe(true);
});


test("each dial level controls a real robot suggestion send", async () => {
  for (const [level, sends] of [["off", false], ["quiet", false], ["normal", true], ["chatty", true]] as const) {
    resetDb();
    const { row } = await person();
    const deviceId = issueDeviceToken(row.id, "robot", "Reachy Mini").deviceId;
    expect(setValue(row, `device:${deviceId}`, "robot.initiative.allowed_here", true).ok).toBe(true);
    expect(setValue(row, `person:${row.id}`, "unprompted.dial", level).ok).toBe(true);
    const offer = createRobotOffer({ personId: row.id, tier: 1, text: "A suggestion", nonPersonalLine: "I have a suggestion.", provenance: "test", expiresAt: new Date(Date.now() + 600000) });
    expect(dispatchRobotOffers(new Date()).sent.includes(offer.id)).toBe(sends);
  }
});

test("a requested reminder still arrives when the person's dial is Off", async () => {
  const { row } = await person();
  expect(setValue(row, `person:${row.id}`, "unprompted.dial", "off").ok).toBe(true);
  registerPackageNotificationTypes({ id: "test", notifications: [{ id: "remind.due", level: "time_sensitive", audience: "person", template: "Reminder: {task}", configurable: true, default_channels: ["in_app"] }] });
  await trigger("remind.due", { task: "call Nadia" }, { personId: row.id });
  expect(listPending(row).map((item) => item.typeId)).toContain("remind.due");
});
