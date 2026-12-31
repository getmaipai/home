// PERCEPT-34 ("watch me do this"): parsing the request, and judging each new camera description of a running task.
import { beforeEach, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { people, robotOffers } from "@/db/schema";
import { issueDeviceToken } from "@/lib/deviceTokens";
import { __resetTasksForTests, startTask, TASK_LOOK_EVERY_MS } from "@/lib/perception/taskSession";
import { onScene, parseWatchRequest, SAY_MAX, onTaskFrame } from "@/lib/perception/watchTask";
import { TestClient } from "./client";
import { resetDb } from "./reset-db";
import { __resetRobotVisionForTests, __setCaptionForTests, __setLookForTests, acceptFrame } from "@/lib/robotVision";

beforeEach(() => { resetDb(); __resetTasksForTests(); });
const T0 = new Date(2026, 9, 16, 12, 0, 0).getTime();
const offers = () => db.select().from(robotOffers).all();

async function household() {
  const client = new TestClient();
  expect((await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" })).status).toBe(201);
  const adult = db.select().from(people).where(eq(people.displayName, "Sage")).get()!;
  const robot = issueDeviceToken(adult.id, "robot", "Reachy Mini").deviceId;
  return { adult, robot };
}

test("parseWatchRequest reads the task words after the phrase", () => {
  expect(parseWatchRequest("watch me fold the towel")).toBe("fold the towel");
  expect(parseWatchRequest("Reachy, watch me assemble the shelf")).toBe("assemble the shelf");
  expect(parseWatchRequest("watch while I cook dinner")).toBe("cook dinner");
  expect(parseWatchRequest("  Watch Me: hang the frames  ")).toBe("hang the frames");
});

test("parseWatchRequest refuses questions, other lines and odd lengths", () => {
  expect(parseWatchRequest("watch TV")).toBeNull();
  expect(parseWatchRequest("Can you watch me?")).toBeNull();
  expect(parseWatchRequest("watch me?")).toBeNull();
  expect(parseWatchRequest("please watch me fold it")).toBeNull(); // the phrase must open the line
  expect(parseWatchRequest("watch me")).toBeNull(); // nothing left over
  expect(parseWatchRequest("watch me x")).toBeNull(); // under two characters
  expect(parseWatchRequest(`watch me ${"a".repeat(81)}`)).toBeNull(); // over eighty characters
  expect(parseWatchRequest(`watch me ${"b".repeat(80)}`)).toBe(`b`.repeat(80));
});

test("onScene speaks once per finding and stays quiet on none", async () => {
  const { adult, robot } = await household();
  expect(startTask({ deviceId: robot, personId: adult.id, what: "assembling a shelf", now: T0 })).toBe(true);
  const seen: Array<{ what: string; caption: string }> = [];
  const verdicts = [
    { kind: "mistake" as const, say: "That panel looks backwards." },
    { kind: "mistake" as const, say: "That panel looks backwards." },
    { kind: "danger" as const, say: "Two screws are missing from the frame." },
  ];
  let call = 0;
  const deps = { judge: async (input: { what: string; caption: string }) => { seen.push(input); return verdicts[Math.min(call++, verdicts.length - 1)] ?? null; } };

  await onScene(robot, "A person holds a wooden panel upside down.", T0, deps);
  expect(seen).toEqual([{ what: "assembling a shelf", caption: "A person holds a wooden panel upside down." }]);
  expect(offers().map((o) => [o.personId, o.text, o.tier])).toEqual([[adult.id, "That panel looks backwards.", 2]]);

  // Within the look window there is no second judge call at all.
  await onScene(robot, "The same panel, still upside down.", T0 + 1_000, deps);
  expect(seen).toHaveLength(1);

  // After the window the same finding is not repeated, and a new one is said.
  await onScene(robot, "The same panel, still upside down.", T0 + TASK_LOOK_EVERY_MS, deps);
  expect(offers()).toHaveLength(1);
  await onScene(robot, "Two screws are missing from the frame.", T0 + 2 * TASK_LOOK_EVERY_MS, deps);
  expect(offers().map((o) => o.text)).toEqual(["That panel looks backwards.", "Two screws are missing from the frame."]);

  // A none verdict says nothing.
  const quiet = { judge: async () => ({ kind: "none" as const, say: "" }) };
  await onScene(robot, "Everything looks fine.", T0 + 3 * TASK_LOOK_EVERY_MS, quiet);
  expect(offers()).toHaveLength(2);
  expect(SAY_MAX).toBe(160);
});

test("onScene does nothing without a task on the device", async () => {
  const { robot } = await household();
  let calls = 0;
  const deps = { judge: async () => { calls += 1; return { kind: "danger" as const, say: "The pan is smoking." }; } };
  await onScene(robot, "A person stands by a stove.", T0, deps);
  expect(calls).toBe(0);
  expect(offers()).toEqual([]);
});

test("a frame with no task running is never judged", async () => {
  let asked = 0;
  await onTaskFrame("dev-idle", new Uint8Array([1]), 0, async () => { asked += 1; return "spill"; });
  expect(asked).toBe(0);
});

test("a phone put down during a focus task is praised once (plan P64)", async () => {
  const { adult, robot } = await household();
  __resetRobotVisionForTests();
  __setCaptionForTests(async () => "A person sits at a desk.");
  let labels: string[] = [];
  __setLookForTests(async () => ({ objects: labels.map((label) => ({ label, count: 1, score: 0.9, uncertain: false })), scene: { light: "bright", tags: [], colours: [] }, cost: { ms: 1, tier: "fast" } }));
  const t = Date.now();
  expect(startTask({ deviceId: robot, personId: adult.id, what: "focus on my homework", now: t })).toBe(true);
  const frame = async (seconds: number, seen: string[]) => {
    labels = seen;
    const out = await acceptFrame({ deviceId: robot, bytes: new Uint8Array([0xff, 0xd8, 0xff, 0xe0, seconds, 0, 0xff, 0xd9]), people: null, brightness: "bright", purpose: "scene", now: t + seconds * 1000 });
    expect(out.ok).toBe(true);
  };
  await frame(5, ["person", "cell phone"]);
  await frame(15, ["person"]);
  expect(offers()).toHaveLength(0); // one look is not enough
  await frame(25, ["person"]);
  await frame(35, ["person", "cell phone"]);
  await frame(45, ["person"]);
  await frame(55, ["person"]);
  expect(offers().map((o) => o.text)).toEqual(["Nice, the phone is down. Keep going."]);
  __setLookForTests(null);
});
