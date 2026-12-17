// PERCEPT-37 (rules I15 and I16): sensors Home Assistant reports become notices for the adults an admin named. No consent step is asked.
import { beforeEach, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { people as peopleTable } from "@/db/schema";
import { resetDb } from "./reset-db";
import { setHouseholdSettingValue } from "@/lib/settings";
import { createPostureWatch, startCareNotices, CARE_REFRESH_MS, POSTURE_LOOK_MS } from "@/lib/careNotices";
import type { HomeAssistantChange } from "@/lib/integrations/homeAssistant";
import type { PostureLook } from "@/lib/careNotices";
import type { PersonRow } from "@/types";

const BASE = new Date(2026, 0, 5, 23, 0, 0); // local hour 23, inside the night window whatever zone the suite runs in
const MIN = 60_000;

function person(id: string, role: string, controls?: string): PersonRow {
  const at = BASE.toISOString();
  db.insert(peopleTable).values({ id, displayName: id, role, controls: controls ?? null, avatarSeed: id, source: "hub", createdAt: at, updatedAt: at, hlc: "1700000000000:0:caretest" } as never).run();
  return db.select().from(peopleTable).where(eq(peopleTable.id, id)).get()! as PersonRow;
}

interface Harness {
  changes: Array<(change: HomeAssistantChange) => void>;
  subscribed: string[][];
  sent: Array<{ typeId: string; text: string; to: string | undefined }>;
  now: number;
  stop: () => void;
  emit: (entityId: string, state: string, at?: number) => void;
  /** Moves the clock the gates read, so a beat can be driven across minutes without waiting for them. */
  advance: (ms: number) => void;
}

/** A frame of joints. Shifting every joint by `shift` keeps the same skeleton in a different place. */
const frame = (shift: number): PostureLook["keypoints"] => ({
  nose: { x: 0.5 + shift, y: 0.4, confidence: 0.9 },
  hip: { x: 0.5 + shift, y: 0.7, confidence: 0.9 },
  knee: { x: 0.52 + shift, y: 0.85, confidence: 0.8 },
});

function harness(look: (entityId: string) => Promise<PostureLook | null>): Harness {
  const changes: Array<(change: HomeAssistantChange) => void> = [];
  const subscribed: string[][] = [];
  const sent: Array<{ typeId: string; text: string; to: string | undefined }> = [];
  let clock = BASE.getTime();
  const stop = startCareNotices({
    subscribe: (_owner, entityIds, callback) => { subscribed.push([...entityIds]); changes.push(callback); return () => {}; },
    send: async (typeId, vars, opts) => { sent.push({ typeId, text: vars.text ?? "", to: opts.recipientId }); },
    now: () => clock,
    look,
  });
  const emit = (entityId: string, state: string, at?: number) => {
    const moment = at ?? clock;
    for (const callback of changes) {
      callback({ entityId, oldState: null, newState: { entity_id: entityId, state, attributes: {} }, at: new Date(moment).toISOString() });
    }
  };
  return { changes, subscribed, sent, now: clock, stop, emit, advance: (ms: number) => { clock += ms; } };
}

const flush = async (): Promise<void> => { await new Promise((resolve) => setTimeout(resolve, 0)); };

beforeEach(() => {
  resetDb();
  setHouseholdSettingValue("home.base_url", "http://homeassistant.local:8123");
  setHouseholdSettingValue("home.access_token", "test-ha-token");
});

test("the switch off sends nothing and subscribes to nothing", async () => {
  const sage = person("person-sageaaa", "owner");
  const run = harness(async () => null);
  expect(run.subscribed).toEqual([]);
  run.emit("binary_sensor.front_door", "on");
  await flush();
  expect(run.sent).toEqual([]);
  expect(sage.id).toMatch(/^person-/);
  expect(CARE_REFRESH_MS).toBe(60_000);
  run.stop();
});

test("a door left open tells the named adult only, and repeating itself says nothing again", async () => {
  person("person-sageaaa", "owner");
  person("person-marlowa", "adult");
  person("person-pippaaa", "teen");
  setHouseholdSettingValue("care.enabled", true);
  setHouseholdSettingValue("care.door_sensors", "binary_sensor.front_door, binary_sensor.back_door");
  setHouseholdSettingValue("care.recipients", "person-marlowa, person-pippaaa");
  const run = harness(async () => null);
  expect(run.subscribed[0]).toEqual(["binary_sensor.front_door", "binary_sensor.back_door"]);
  run.emit("binary_sensor.front_door", "on");
  await flush();
  expect(run.sent).toEqual([{ typeId: "house.care_sensor", text: "A door was opened at night.", to: "person-marlowa" }]);
  run.emit("binary_sensor.front_door", "on", BASE.getTime() + MIN);
  await flush();
  expect(run.sent).toHaveLength(1);
  run.emit("binary_sensor.front_door", "off", BASE.getTime() + 2 * MIN);
  await flush();
  expect(run.sent).toHaveLength(1);
  run.stop();
});

test("a person seen while the away watch is on notifies once", async () => {
  person("person-sageaaa", "owner");
  setHouseholdSettingValue("care.enabled", true);
  setHouseholdSettingValue("care.person_sensors", "binary_sensor.hall_person");
  setHouseholdSettingValue("care.away_watch", true);
  const run = harness(async () => null);
  run.emit("binary_sensor.hall_person", "on");
  await flush();
  expect(run.sent).toEqual([{ typeId: "house.person_seen", text: "A person was seen at home.", to: "person-sageaaa" }]);
  run.emit("binary_sensor.hall_person", "on", BASE.getTime() + MIN);
  await flush();
  expect(run.sent).toHaveLength(1);
  run.stop();
});

test("a teen recipient is never told, whatever the key says", async () => {
  person("person-sageaaa", "owner");
  person("person-pippaaa", "teen");
  setHouseholdSettingValue("care.enabled", true);
  setHouseholdSettingValue("care.door_sensors", "binary_sensor.front_door");
  setHouseholdSettingValue("care.person_sensors", "binary_sensor.hall_person");
  setHouseholdSettingValue("care.away_watch", true);
  setHouseholdSettingValue("care.recipients", "person-pippaaa");
  const run = harness(async () => null);
  run.emit("binary_sensor.front_door", "on");
  run.emit("binary_sensor.hall_person", "on", BASE.getTime() + MIN);
  await flush();
  expect(run.sent.map((row) => row.to)).toEqual([]);
  run.stop();
});

test("lying still for over three minutes tells the adult once, and moving while lying tells nobody", async () => {
  person("person-sageaaa", "owner");
  setHouseholdSettingValue("care.enabled", true);
  setHouseholdSettingValue("care.posture_cameras", "camera.hallway");
  expect(POSTURE_LOOK_MS).toBe(10_000);

  /** A watch of its own, so beats can be driven by hand instead of waiting for the ten second timer. */
  const watchFor = (look: (beat: number) => Promise<PostureLook | null>) => {
    const sent: Array<{ typeId: string; text: string; to: string | undefined }> = [];
    let clock = BASE.getTime();
    const watch = createPostureWatch({ subscribe: () => () => {}, send: async (typeId, vars, opts) => { sent.push({ typeId, text: vars.text ?? "", to: opts.recipientId }); }, now: () => clock, look: (entityId) => look(beat) });
    let beat = 0;
    return { sent, step: async (): Promise<void> => { clock += POSTURE_LOOK_MS; await watch.beat(); beat++; await flush(); } };
  };

  const still = watchFor(async (index) => ({ posture: index === 0 ? "upright" : "lying", keypoints: frame(0) }));
  // One beat per look: upright first, then the same frame again until the stillness and the wait have both run out.
  for (let beat = 0; beat < 20; beat++) await still.step();
  expect(still.sent).toEqual([{ typeId: "house.care_sensor", text: "Someone has been lying still. Please check on them.", to: "person-sageaaa" }]);

  const moving = watchFor(async (index) => ({ posture: index === 0 ? "upright" : "lying", keypoints: frame(index * 0.05) }));
  for (let beat = 0; beat < 25; beat++) await moving.step();
  expect(moving.sent).toEqual([]);
});