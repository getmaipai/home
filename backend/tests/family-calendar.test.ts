// FAMILY-CAL-01: only the person writes their sharing switch, and the endpoint is for their own sign-in only.
import { beforeEach, expect, spyOn, test } from "bun:test";
import { eq } from "drizzle-orm";
import { TestClient } from "./client";
import * as turnNext from "@/lib/turnMachine/turnNext";
import { resetDb } from "./reset-db";
import { db } from "@/db";
import { devices, people, sessions } from "@/db/schema";
import { __resetSettingsCacheForTests, listValues, resetValue, setHouseholdSettingValue, setValue, sharesFreeBusy } from "@/lib/settings";
import { placeSetting, settingsViewerFor } from "@/lib/settingsAreas";
import { getRegistry } from "@/lib/settingsRegistry";

const KEY = "calendar.share_free_busy";
const dayFromNow = (n: number) => {
  const d = new Date();
  d.setDate(d.getDate() + n);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};
const range = (from: number, to: number) => `/api/family-calendar/free?from=${dayFromNow(from)}&to=${dayFromNow(to)}`;
const URL = range(0, 1);

beforeEach(() => {
  resetDb();
  __resetSettingsCacheForTests();
});

async function household() {
  const client = new TestClient();
  expect((await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" })).status).toBe(201);
  const add = async (displayName: string, role: string) => {
    expect((await client.post("/api/people", { displayName, role, ...(role !== "child" && role !== "teen" ? { secret: "0000" } : {}) })).status).toBe(201);
    return db.select().from(people).where(eq(people.displayName, displayName)).get()!;
  };
  return {
    client,
    owner: db.select().from(people).where(eq(people.displayName, "Sage")).get()!,
    admin: await add("Quill", "admin"),
    adult: await add("Marlow", "adult"),
    teen: await add("Willow", "teen"),
    child: await add("Bramble", "child"),
  };
}

test("an owner or admin can neither set nor reset another person's switch", async () => {
  const { owner, admin, adult, teen, child } = await household();
  setHouseholdSettingValue("tools.calendar.roles", "everyone_known");
  for (const actor of [owner, admin]) {
    for (const target of [adult, teen, child]) {
      for (const value of [true, false]) expect(setValue(actor, `person:${target.id}`, KEY, value)).toMatchObject({ ok: false, status: 403 });
      expect(resetValue(actor, `person:${target.id}`, KEY)).toMatchObject({ ok: false, status: 403 });
      expect(sharesFreeBusy(target.id)).toBe(false);
    }
  }
  expect(setValue(child, `person:${child.id}`, KEY, true).ok).toBe(true);
  expect(resetValue(owner, `person:${child.id}`, KEY)).toMatchObject({ ok: false, status: 403 });
  expect(sharesFreeBusy(child.id)).toBe(true);
  expect(resetValue(child, `person:${child.id}`, KEY).ok).toBe(true);
  expect(sharesFreeBusy(child.id)).toBe(false);
});

test("the switch is listed only to its own eligible person, and is off by default", async () => {
  const { owner, adult, child } = await household();
  const find = (actor: typeof owner, id: string) => {
    const listed = listValues(actor, `person:${id}`);
    return listed.ok ? listed.value.find((v) => v.key === KEY) : undefined;
  };
  expect(find(adult, adult.id)).toMatchObject({ value: false });
  expect(find(owner, child.id)).toBeUndefined();
  expect(find(child, child.id)).toBeUndefined();
});

test("the endpoint needs a sign-in, a personal browser and an eligible person", async () => {
  const { client, owner } = await household();
  expect((await new TestClient().get(URL)).status).toBe(401);
  const ok = await client.get(URL);
  expect(ok.status).toBe(200);
  expect(await ok.json()).toEqual({ members: [], everyone: { basedOn: [], free: [] } });
  for (const bad of [range(0, 30), range(-1, 0), range(90, 91)]) expect((await client.get(bad)).status).toBe(400);

  const now = new Date().toISOString();
  db.insert(devices).values({ id: "device-fam", kind: "tv", name: "Wall", personId: owner.id, createdAt: now, updatedAt: now, hlc: "1:0:test" }).run();
  db.update(sessions).set({ deviceId: "device-fam" }).where(eq(sessions.personId, owner.id)).run();
  expect((await client.get(URL)).status).toBe(403);
  const put = (value: boolean) => client.put("/api/settings", { scope: `person:${owner.id}`, key: KEY, value });
  expect((await put(true)).status).toBe(403);
  expect(sharesFreeBusy(owner.id)).toBe(false);
  expect((await put(false)).status).toBe(200);

  db.update(sessions).set({ deviceId: null }).where(eq(sessions.personId, owner.id)).run();
  db.update(people).set({ role: "child" }).where(eq(people.id, owner.id)).run();
  const { __clearSessionCacheForTests } = await import("@/middleware/auth");
  __clearSessionCacheForTests();
  const refused = await client.get(URL);
  expect(refused.status).toBe(403);
  expect(JSON.stringify(await refused.json())).not.toMatch(/child|teen|age|adult/i);
});

test("losing access deletes the opt-in, so it does not come back when access does", async () => {
  const { owner, teen } = await household();
  const roles = (value: string) => expect(setValue(owner, "household", "tools.calendar.roles", value).ok).toBe(true);
  roles("adults_and_teens");
  expect(setValue(teen, `person:${teen.id}`, KEY, true).ok).toBe(true);
  roles("adults");
  roles("adults_and_teens");
  expect(sharesFreeBusy(teen.id)).toBe(false);
});

test("the switch has one page, Account > Calendar, and only for someone the calendar is offered to", async () => {
  const { adult, child } = await household();
  const key = getRegistry().find((entry) => entry.key === KEY)!;
  expect(placeSetting(key, settingsViewerFor(adult))).toMatchObject({ section: "account", page: "calendar" });
  expect(placeSetting(key, settingsViewerFor(child))).toBeUndefined();
  setHouseholdSettingValue("tools.calendar.roles", "everyone_known");
  expect(placeSetting(key, settingsViewerFor(child))).toMatchObject({ section: "account", page: "calendar" });
});

test("a paired device's written chat turn is marked as one, so chat never gives it the household view", async () => {
  const { client, owner } = await household();
  const now = new Date().toISOString();
  db.insert(devices).values({ id: "device-tab", kind: "tablet", name: "Kitchen", personId: owner.id, createdAt: now, updatedAt: now, hlc: "1:0:test" }).run();
  const seen: Array<{ pairedDevice?: boolean; deviceId?: string }> = [];
  const stop = async (...args: unknown[]) => { seen.push(args[3] as { pairedDevice?: boolean; deviceId?: string }); throw new Error("stop here"); };
  const spies = [spyOn(turnNext, "runTurnNext").mockImplementation(stop as never), spyOn(turnNext, "runTurnNextStream").mockImplementation(stop as never)];
  try {
    const say = async () => {
      await client.post("/api/turn", { text: "When is everyone free Saturday" });
      await client.post("/api/turn/stream", { text: "When is everyone free Saturday" });
    };
    await say();
    db.update(sessions).set({ deviceId: "device-tab" }).where(eq(sessions.personId, owner.id)).run();
    const { __clearSessionCacheForTests } = await import("@/middleware/auth");
    __clearSessionCacheForTests();
    await say();
  } finally {
    for (const spy of spies) spy.mockRestore();
  }
  expect(seen.map((opts) => opts.pairedDevice === true)).toEqual([false, false, true, true]);
  expect(seen.every((opts) => opts.deviceId === undefined)).toBe(true);
});
