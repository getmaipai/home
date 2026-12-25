import { beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { eq } from "drizzle-orm";
import { TestClient } from "./client";
import { resetDb } from "./reset-db";
import { db } from "@/db";
import { people } from "@/db/schema";
import { issueDeviceToken } from "@/lib/deviceTokens";
import { getDeviceSettingValue, setValue } from "@/lib/settings";
import type { PersonRow } from "@/types";

setDefaultTimeout(20_000);

// D1: a robot that ships on notices, learns and answers in a family room; a child's, teen's or guest's robot and a stored choice are untouched.
const ON = ["robot.wake.soft_word", "robot.perception.seen_before", "robot.gestures.enabled", "robot.knows_what_is_playing", "robot.addressed_self_tune"];
// Left off on purpose: open mic, no-wake-word listening, waking to speak, live view, tailnet, auto dance, quick reaction.
const OFF = ["robot.barge_in.open_mic", "robot.dance.auto"];

beforeEach(() => { resetDb(); });

async function robots(): Promise<{ owner: PersonRow; adult: string; child: string; guest: string }> {
  const client = new TestClient();
  expect((await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" })).status).toBe(201);
  const owner = db.select().from(people).where(eq(people.displayName, "Sage")).get()! as PersonRow;
  const kid = ((await (await client.post("/api/people", { displayName: "Rin", role: "child" })).json()) as { id: string }).id;
  const guestId = ((await (await client.post("/api/people", { displayName: "Visitor", role: "guest" })).json()) as { id: string }).id;
  return {
    owner,
    adult: issueDeviceToken(owner.id, "robot", "Robot").deviceId,
    child: issueDeviceToken(kid, "robot", "Kid robot").deviceId,
    guest: issueDeviceToken(guestId, "robot", "Guest robot").deviceId,
  };
}

describe("family-room robot defaults", () => {
  test("an adult's robot reads the family-room abilities as on", async () => {
    const r = await robots();
    for (const id of [r.adult]) for (const key of ON) expect([id, key, getDeviceSettingValue(id, key)]).toEqual([id, key, true]);
  });
  test("a child's and a guest's robot keep them off", async () => {
    const r = await robots();
    for (const id of [r.child, r.guest]) for (const key of ON) expect([id, key, getDeviceSettingValue(id, key)]).toEqual([id, key, false]);
  });
  test("a stored off wins on an adult's robot", async () => {
    const r = await robots();
    for (const key of ON) expect((await setValue(r.owner, `device:${r.adult}`, key, false)).ok).toBe(true);
    for (const key of ON) expect([key, getDeviceSettingValue(r.adult, key)]).toEqual([key, false]);
  });
  test("the risky abilities stay off by default", async () => {
    const r = await robots();
    for (const key of OFF) expect([key, getDeviceSettingValue(r.adult, key)]).toEqual([key, false]);
  });
});
