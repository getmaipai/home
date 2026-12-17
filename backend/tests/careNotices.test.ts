// PERCEPT-37 (rules I15 and I16): sensors Home Assistant reports become notices for the adults an admin named. No consent step is asked.
import { beforeEach, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { people as peopleTable } from "@/db/schema";
import { resetDb } from "./reset-db";
import { setHouseholdSettingValue } from "@/lib/settings";
import { startCareNotices, CARE_REFRESH_MS } from "@/lib/careNotices";
import type { HomeAssistantChange } from "@/lib/integrations/homeAssistant";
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
}

function harness(): Harness {
  const changes: Array<(change: HomeAssistantChange) => void> = [];
  const subscribed: string[][] = [];
  const sent: Array<{ typeId: string; text: string; to: string | undefined }> = [];
  let clock = BASE.getTime();
  const stop = startCareNotices({
    subscribe: (_owner, entityIds, callback) => { subscribed.push([...entityIds]); changes.push(callback); return () => {}; },
    send: async (typeId, vars, opts) => { sent.push({ typeId, text: vars.text ?? "", to: opts.recipientId }); },
    now: () => clock,
  });
  const emit = (entityId: string, state: string, at?: number) => {
    const moment = at ?? clock;
    for (const callback of changes) {
      callback({ entityId, oldState: null, newState: { entity_id: entityId, state, attributes: {} }, at: new Date(moment).toISOString() });
    }
  };
  return { changes, subscribed, sent, now: clock, stop, emit };
}

const flush = async (): Promise<void> => { await new Promise((resolve) => setTimeout(resolve, 0)); };

beforeEach(() => {
  resetDb();
  setHouseholdSettingValue("home.base_url", "http://homeassistant.local:8123");
  setHouseholdSettingValue("home.access_token", "test-ha-token");
});

test("the switch off sends nothing and subscribes to nothing", async () => {
  const sage = person("person-sageaaa", "owner");
  const run = harness();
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
  const run = harness();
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
  const run = harness();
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
  const run = harness();
  run.emit("binary_sensor.front_door", "on");
  run.emit("binary_sensor.hall_person", "on", BASE.getTime() + MIN);
  await flush();
  expect(run.sent.map((row) => row.to)).toEqual([]);
  run.stop();
});