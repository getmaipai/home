// PERCEPT-34, rule I11: during a task a person asked for, Home may look again and speak first. The session ends with the task.
import { beforeEach, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { people, robotOffers } from "@/db/schema";
import { issueDeviceToken } from "@/lib/deviceTokens";
import { __resetTasksForTests, activeTask, endTask, heardDuringTask, lookDue, noteFinding, startTask, TASK_LOOK_EVERY_MS, TASK_TIMEOUT_MS } from "@/lib/perception/taskSession";
import { TestClient } from "../client";
import { resetDb } from "../reset-db";

beforeEach(() => { resetDb(); __resetTasksForTests(); });
const T0 = new Date(2026, 9, 16, 12, 0, 0).getTime();
const offers = () => db.select().from(robotOffers).all();

async function household() {
  const client = new TestClient();
  expect((await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" })).status).toBe(201);
  const adult = db.select().from(people).where(eq(people.displayName, "Sage")).get()!;
  const childId = ((await (await client.post("/api/people", { displayName: "Rin", role: "child" })).json()) as { id: string }).id;
  const robot = issueDeviceToken(adult.id, "robot", "Reachy Mini").deviceId;
  const childRobot = issueDeviceToken(childId, "robot", "Reachy Mini").deviceId;
  return { adult, childId, robot, childRobot };
}

test("a task looks again on a timer and speaks up about a mistake once", async () => {
  const { adult, robot } = await household();
  expect(startTask({ deviceId: robot, personId: adult.id, what: "assembling a shelf", now: T0 })).toBe(true);
  expect(lookDue(robot, T0)).toBe(true);
  expect(lookDue(robot, T0 + 1000)).toBe(false);
  expect(lookDue(robot, T0 + TASK_LOOK_EVERY_MS)).toBe(true);
  expect(noteFinding(robot, { kind: "mistake", say: "That panel looks backwards." }, T0 + 2000)).toBe(true);
  expect(noteFinding(robot, { kind: "mistake", say: "That panel looks backwards." }, T0 + 3000)).toBe(false);
  expect(offers().map((o) => [o.personId, o.text, o.tier])).toEqual([[adult.id, "That panel looks backwards.", 2]]);
});

test("it ends on stop, on timeout and when the task is done, and then says nothing", async () => {
  const { adult, robot } = await household();
  startTask({ deviceId: robot, personId: adult.id, what: "cooking", now: T0 });
  expect(heardDuringTask(robot, "keep going", T0 + 1)).toBe(false);
  expect(heardDuringTask(robot, "okay stop watching", T0 + 2)).toBe(true);
  expect(activeTask(robot, T0 + 3)).toBeNull();
  expect(noteFinding(robot, { kind: "danger", say: "The pan is smoking." }, T0 + 4)).toBe(false);

  startTask({ deviceId: robot, personId: adult.id, what: "cooking", now: T0 });
  expect(activeTask(robot, T0 + TASK_TIMEOUT_MS - 1)?.what).toBe("cooking");
  expect(activeTask(robot, T0 + TASK_TIMEOUT_MS)).toBeNull();
  expect(lookDue(robot, T0 + TASK_TIMEOUT_MS)).toBe(false);

  startTask({ deviceId: robot, personId: adult.id, what: "cooking", now: T0 });
  endTask(robot);
  expect(activeTask(robot, T0 + 1)).toBeNull();
  expect(offers()).toEqual([]);
});

test("a child cannot start one, and a child's robot never looks or speaks", async () => {
  const { adult, childId, robot, childRobot } = await household();
  expect(startTask({ deviceId: robot, personId: childId, what: "drawing", now: T0 })).toBe(false);
  expect(startTask({ deviceId: childRobot, personId: adult.id, what: "drawing", now: T0 })).toBe(false);
  expect(lookDue(childRobot, T0)).toBe(false);
});
