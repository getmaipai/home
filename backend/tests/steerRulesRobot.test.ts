import { beforeEach, describe, expect, test } from "bun:test";
import { TestClient } from "./client";
import { resetDb } from "./reset-db";
import { db } from "@/db";
import { people } from "@/db/schema";
import { eq } from "drizzle-orm";
import type { PersonRow } from "@/types";
import { setHouseholdSettingValue, setValue } from "@/lib/settings";

beforeEach(() => resetDb());

async function pairRobot() {
  const person = new TestClient();
  await person.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  const actor = db.select().from(people).where(eq(people.displayName, "Sage")).get()! as PersonRow;
  setHouseholdSettingValue("home.robots.enabled", true);
  const robot = new TestClient();
  const response = await robot.post("/api/auth/quick-connect/code", { label: "Rover", kind: "robot" });
  return { person, robot, ...(await response.json() as { code: string; poll_token: string }), actor };
}

import { parsePlainRule } from "@/lib/plainRuleDecision";

describe("written rules on robot approval", () => {
  test("block refuses a robot credential grant before the approval is recorded", async () => {
    const { person, robot, code, poll_token, actor } = await pairRobot();
    expect(setValue(actor, `person:${actor.id}`, "approvals.plain_rules", JSON.stringify([{ ...parsePlainRule("never approve a robot")!, words: "never approve a robot" }])).ok).toBe(true);
    const response = await person.post("/api/auth/quick-connect/approve", { code });
    expect(response.status).toBe(403);
    expect((await robot.get(`/api/auth/quick-connect/poll?poll_token=${poll_token}`)).status).toBe(200);
    expect(await (await robot.get(`/api/auth/quick-connect/poll?poll_token=${poll_token}`)).json()).toEqual({ status: "pending" });
  });

  test("ask is satisfied by the person's explicit approve press", async () => {
    const { person, robot, code, poll_token, actor } = await pairRobot();
    expect(setValue(actor, `person:${actor.id}`, "approvals.plain_rules", JSON.stringify([{ ...parsePlainRule("ask me before you approve a robot")!, words: "ask me before you approve a robot" }])).ok).toBe(true);
    expect((await person.post("/api/auth/quick-connect/approve", { code })).status).toBe(200);
    const result = await robot.get(`/api/auth/quick-connect/poll?poll_token=${poll_token}`);
    expect((await result.json() as { status: string }).status).toBe("approved");
  });
});
