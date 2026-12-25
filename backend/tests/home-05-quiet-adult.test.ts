// HOME-05 (adult side): an adult's own quiet hours, driven the way a person does it: set the window through the settings route, then the
// notices the companion starts on its own are held and arrive when the window ends, while safety and alarms still ring. The clock is injected.
import { afterEach, beforeEach, expect, test, setSystemTime } from "bun:test";
import { TestClient } from "./client";
import { resetDb } from "./reset-db";
import { db } from "@/db";
import { people } from "@/db/schema";
import { eq } from "drizzle-orm";
import { setHouseholdSettingValue } from "@/lib/settings";
import { deliverHeldNotifications, listPending, trigger } from "@/lib/notifications";
import { registerPackageNotificationTypes } from "@/lib/notificationTypes";
import type { PersonRow } from "@/types";

beforeEach(() => resetDb());
afterEach(() => setSystemTime());

async function signedIn(name: string, ownerClient?: TestClient): Promise<{ client: TestClient; row: PersonRow }> {
  if (!ownerClient) {
    const client = new TestClient();
    await client.post("/api/auth/setup", { displayName: name, secret: "correcthorse" });
    return { client, row: db.select().from(people).where(eq(people.displayName, name)).get() as PersonRow };
  }
  const created = await ownerClient.post("/api/people", { displayName: name, role: "adult", secret: "0000" });
  const { id } = (await created.json()) as { id: string };
  const client = new TestClient();
  const res = await client.post("/api/auth/verify-secret", { personId: id, secret: "0000" });
  expect(res.status).toBe(200);
  return { client, row: db.select().from(people).where(eq(people.id, id)).get() as PersonRow };
}
const put = (client: TestClient, scope: string, key: string, value: unknown) => client.request("/api/settings", { method: "PUT", body: { scope, key, value } });
const types = (row: PersonRow) => listPending(row).map((item) => item.typeId).sort();

test("an adult's own quiet hours hold reply alerts and the morning note until the window ends; safety and alarms still ring; another adult is not held", async () => {
  registerPackageNotificationTypes({ id: "alarm", notifications: [{ id: "alarm.due", level: "time_sensitive", audience: "person", template: "Alarm: {task}", configurable: true, default_channels: ["in_app"] }] });
  const sage = await signedIn("Sage");
  const atlas = await signedIn("Atlas", sage.client);
  const iris = await signedIn("Iris", sage.client);
  // Household quiet hours are a minute long at 21:00, so only Atlas's own window matters at 01:30 Chicago time.
  setHouseholdSettingValue("household.quiet_hours.from", "21:00");
  setHouseholdSettingValue("household.quiet_hours.to", "21:01");
  for (const who of [atlas, iris]) expect((await put(who.client, `person:${who.row.id}`, "time.time_zone", "America/Chicago")).status).toBe(200);
  expect((await put(atlas.client, `person:${atlas.row.id}`, "person.quiet_hours.from", "00:30")).status).toBe(200);
  expect((await put(atlas.client, `person:${atlas.row.id}`, "person.quiet_hours.to", "06:00")).status).toBe(200);
  // An adult cannot set another adult's hours.
  expect((await put(atlas.client, `person:${iris.row.id}`, "person.quiet_hours.from", "00:30")).status).toBe(403);

  setSystemTime(new Date("2026-11-10T07:30:00Z")); // 01:30 in Chicago
  for (const who of [atlas, iris]) {
    await trigger("mail.reply_arrived", {}, { personId: who.row.id });
    await trigger("brief.ready", { text: "Good morning." }, { personId: who.row.id });
    await trigger("alarm.due", { task: "wake up" }, { personId: who.row.id });
  }
  // Safety help goes to the owner, who has a window of their own too: it still arrives inside it.
  expect((await put(sage.client, `person:${sage.row.id}`, "person.quiet_hours.from", "00:30")).status).toBe(200);
  expect((await put(sage.client, `person:${sage.row.id}`, "person.quiet_hours.to", "06:00")).status).toBe(200);
  await trigger("safety.flagged_turn", { childName: "Nova", categories: "self_harm" });
  expect(types(sage.row)).toContain("safety.flagged_turn");
  expect(types(atlas.row)).not.toContain("brief.ready");
  expect(types(atlas.row)).not.toContain("mail.reply_arrived");
  expect(types(iris.row)).toEqual(expect.arrayContaining(["alarm.due", "brief.ready", "mail.reply_arrived"]));
  expect(types(atlas.row)).toContain("alarm.due");

  setSystemTime(new Date("2026-11-10T11:59:00Z")); // 05:59, still inside
  await deliverHeldNotifications();
  expect(types(atlas.row)).not.toContain("mail.reply_arrived");
  setSystemTime(new Date("2026-11-10T12:00:00Z")); // 06:00, window over
  await deliverHeldNotifications();
  expect(types(atlas.row)).toEqual(expect.arrayContaining(["alarm.due", "brief.ready", "mail.reply_arrived"]));
});

async function household(): Promise<{ sage: Awaited<ReturnType<typeof signedIn>>; atlas: Awaited<ReturnType<typeof signedIn>> }> {
  const sage = await signedIn("Sage");
  const atlas = await signedIn("Atlas", sage.client);
  // A minute-long household window at 21:00 keeps the household's own quiet hours out of the way at 01:30 and 13:00 Chicago time.
  setHouseholdSettingValue("household.quiet_hours.from", "21:00");
  setHouseholdSettingValue("household.quiet_hours.to", "21:01");
  const own = `person:${atlas.row.id}`;
  expect((await put(atlas.client, own, "time.time_zone", "America/Chicago")).status).toBe(200);
  expect((await put(atlas.client, own, "person.quiet_hours.from", "00:30")).status).toBe(200);
  expect((await put(atlas.client, own, "person.quiet_hours.to", "06:00")).status).toBe(200);
  return { sage, atlas };
}

test("an adult can choose the days their own quiet hours start, and only themself can", async () => {
  const { sage, atlas } = await household();
  const own = `person:${atlas.row.id}`;
  // The window 00:30 to 06:00 starts on the listed day: 2026-11-10 is a Tuesday, so the window of that morning belongs to Tuesday.
  expect((await put(atlas.client, own, "person.quiet_hours.days", ["sat", "sun"])).status).toBe(200);
  expect((await put(sage.client, own, "person.quiet_hours.days", ["mon"])).status).toBe(403);
  setSystemTime(new Date("2026-11-10T07:30:00Z")); // Tuesday 01:30 Chicago, not a listed day
  await trigger("brief.ready", { text: "Good morning." }, { personId: atlas.row.id });
  expect(types(atlas.row)).toEqual(["brief.ready"]);
  expect((await put(atlas.client, own, "person.quiet_hours.days", ["tue"])).status).toBe(200);
  await trigger("mail.reply_arrived", {}, { personId: atlas.row.id });
  expect(types(atlas.row)).toEqual(["brief.ready"]);
  setSystemTime(new Date("2026-11-10T12:00:00Z"));
  await deliverHeldNotifications();
  expect(types(atlas.row)).toEqual(["brief.ready", "mail.reply_arrived"]);
});

test("an adult can turn their own quiet hours off, even where the household has some", async () => {
  const { atlas } = await household();
  const own = `person:${atlas.row.id}`;
  setHouseholdSettingValue("household.quiet_hours.from", "00:00");
  setHouseholdSettingValue("household.quiet_hours.to", "23:59");
  setSystemTime(new Date("2026-11-10T07:30:00Z"));
  await trigger("brief.ready", { text: "Good morning." }, { personId: atlas.row.id });
  expect(types(atlas.row)).toEqual([]);
  expect((await put(atlas.client, own, "person.quiet_hours.enabled", false)).status).toBe(200);
  await trigger("mail.reply_arrived", {}, { personId: atlas.row.id });
  expect(types(atlas.row)).toEqual(["mail.reply_arrived"]);
});

test("a teen or a child is never loosened by the adult keys: the household hours still hold their notices", async () => {
  const sage = await signedIn("Sage");
  setHouseholdSettingValue("household.quiet_hours.from", "21:00");
  setHouseholdSettingValue("household.quiet_hours.to", "07:00");
  for (const [name, role] of [["Marlow", "teen"], ["Nova", "child"]] as const) {
    const created = await sage.client.post("/api/people", { displayName: name, role });
    const { id } = (await created.json()) as { id: string };
    // Even with the keys written for them, the household window still binds them (the hub zone is the clock here).
    await put(sage.client, `person:${id}`, "person.quiet_hours.enabled", false);
    await put(sage.client, `person:${id}`, "person.quiet_hours.days", ["sat"]);
    const row = db.select().from(people).where(eq(people.id, id)).get() as PersonRow;
    const { quietHours } = await import("@/lib/notifications");
    expect(quietHours(row, new Date(2026, 9, 6, 22, 30)).active).toBe(true);
  }
});

test("the adult quiet-hours keys are written by an adult for themself only: a teen, a child, an admin for a minor and a guest are refused", async () => {
  const sage = await signedIn("Sage");
  const atlas = await signedIn("Atlas", sage.client);
  const minors: { id: string; client: TestClient }[] = [];
  for (const [name, role] of [["Marlow", "teen"], ["Nova", "child"]] as const) {
    const created = await sage.client.post("/api/people", { displayName: name, role });
    const { id } = (await created.json()) as { id: string };
    const client = new TestClient();
    await client.post("/api/auth/select", { personId: id });
    minors.push({ id, client });
  }
  for (const [key, value] of [["person.quiet_hours.enabled", false], ["person.quiet_hours.days", ["sat"]]] as const) {
    expect((await put(atlas.client, `person:${atlas.row.id}`, key, value)).status).toBe(200);
    for (const minor of minors) {
      expect((await put(minor.client, `person:${minor.id}`, key, value)).status).toBe(403);
      expect((await put(sage.client, `person:${minor.id}`, key, value)).status).toBe(403);
    }
    expect((await put(new TestClient(), `person:${atlas.row.id}`, key, value)).status).toBe(401);
  }
});

test("start and end at the same time is quiet all day, on the listed days only", async () => {
  const { atlas } = await household();
  const own = `person:${atlas.row.id}`;
  expect((await put(atlas.client, own, "person.quiet_hours.from", "22:00")).status).toBe(200);
  expect((await put(atlas.client, own, "person.quiet_hours.to", "22:00")).status).toBe(200);
  expect((await put(atlas.client, own, "person.quiet_hours.days", ["sat"])).status).toBe(200);
  const { quietHours } = await import("@/lib/notifications");
  expect(quietHours(atlas.row, new Date("2026-11-14T18:00:00Z")).active).toBe(true); // Saturday noon Chicago
  expect(quietHours(atlas.row, new Date("2026-11-10T18:00:00Z")).active).toBe(false); // Tuesday noon
  expect((await put(atlas.client, own, "person.quiet_hours.days", ["sun", "mon", "tue", "wed", "thu", "fri", "sat"])).status).toBe(200);
  expect(quietHours(atlas.row, new Date("2026-11-10T18:00:00Z")).active).toBe(true);
});

test("a guardian's quiet hours never hold the worried-child check-in notice", async () => {
  const { sage } = await household();
  const own = `person:${sage.row.id}`;
  expect((await put(sage.client, own, "time.time_zone", "America/Chicago")).status).toBe(200);
  expect((await put(sage.client, own, "person.quiet_hours.from", "00:30")).status).toBe(200);
  expect((await put(sage.client, own, "person.quiet_hours.to", "06:00")).status).toBe(200);
  setSystemTime(new Date("2026-11-10T07:30:00Z")); // 01:30 in Chicago, inside the window
  await trigger("child.worrying_conversation", { childName: "Nova" });
  expect(types(sage.row)).toContain("child.worrying_conversation");
});

test("the day list refuses unknown day names and a non-list, and the switch refuses a non-boolean", async () => {
  const { atlas } = await household();
  const own = `person:${atlas.row.id}`;
  for (const bad of [["funday"], ["Sat"], "sat", 6, [1], [null]]) expect((await put(atlas.client, own, "person.quiet_hours.days", bad)).status).toBe(400);
  for (const bad of ["no", 0, null]) expect((await put(atlas.client, own, "person.quiet_hours.enabled", bad)).status).toBe(400);
  const { quietHours } = await import("@/lib/notifications");
  expect((await put(atlas.client, own, "person.quiet_hours.days", [])).status).toBe(200);
  // An empty list is the same as every day (never silently "no quiet hours").
  expect(quietHours(atlas.row, new Date("2026-11-10T07:30:00Z")).active).toBe(true);
});

test("resetting the adult quiet-hours keys is held the same way: a teen, a child and an admin for a minor are refused", async () => {
  const sage = await signedIn("Sage");
  const created = await sage.client.post("/api/people", { displayName: "Marlow", role: "teen" });
  const { id } = (await created.json()) as { id: string };
  const teen = new TestClient();
  await teen.post("/api/auth/select", { personId: id });
  for (const key of ["person.quiet_hours.enabled", "person.quiet_hours.days"]) {
    for (const client of [teen, sage.client]) {
      const res = await client.post("/api/settings/reset", { scope: `person:${id}`, key });
      expect(res.status).toBe(403);
    }
  }
});

// The end of a window is the end of the quiet time itself, on the person's own clock, including across a clock change.
type Who = Awaited<ReturnType<typeof signedIn>>;
async function windowOf(atlas: Who, from: string, to: string, days?: string[]): Promise<void> {
  const own = `person:${atlas.row.id}`;
  expect((await put(atlas.client, own, "person.quiet_hours.from", from)).status).toBe(200);
  expect((await put(atlas.client, own, "person.quiet_hours.to", to)).status).toBe(200);
  if (days) expect((await put(atlas.client, own, "person.quiet_hours.days", days)).status).toBe(200);
}
async function verdict(atlas: Who, at: string) {
  const { quietHours } = await import("@/lib/notifications");
  const got = quietHours(atlas.row, new Date(at));
  return { active: got.active, end: got.endAt.toISOString() };
}

test("same start and end time on one listed day: held until that day ends, not until the end time next day", async () => {
  const { atlas } = await household();
  await windowOf(atlas, "22:00", "22:00", ["tue"]);
  expect(await verdict(atlas, "2026-11-11T05:50:00Z")).toEqual({ active: true, end: "2026-11-11T06:00:00.000Z" }); // Tue 23:50 -> Wed 00:00 Chicago
  expect(await verdict(atlas, "2026-11-10T18:00:00Z")).toEqual({ active: true, end: "2026-11-11T06:00:00.000Z" });
});

test("same start and end time on consecutive listed days: ends when the first unlisted day begins", async () => {
  const { atlas } = await household();
  await windowOf(atlas, "22:00", "22:00", ["tue", "wed"]);
  expect(await verdict(atlas, "2026-11-10T18:00:00Z")).toEqual({ active: true, end: "2026-11-12T06:00:00.000Z" }); // Thu 00:00 Chicago
  expect(await verdict(atlas, "2026-11-11T18:00:00Z")).toEqual({ active: true, end: "2026-11-12T06:00:00.000Z" });
});

test("a window inside one day ends at its end time; one that crosses midnight into an unlisted day still ends at its end time", async () => {
  const { atlas } = await household();
  await windowOf(atlas, "09:00", "17:00", ["tue"]);
  expect(await verdict(atlas, "2026-11-10T16:00:00Z")).toEqual({ active: true, end: "2026-11-10T23:00:00.000Z" });
  await windowOf(atlas, "22:00", "07:00", ["tue"]);
  expect(await verdict(atlas, "2026-11-11T05:00:00Z")).toEqual({ active: true, end: "2026-11-11T13:00:00.000Z" }); // Tue 23:00 -> Wed 07:00
  expect(await verdict(atlas, "2026-11-11T09:00:00Z")).toEqual({ active: true, end: "2026-11-11T13:00:00.000Z" }); // Wed 03:00, started Tue
});

test("clock changes: the window ends at the right local time on the spring-forward and fall-back nights", async () => {
  const { atlas } = await household();
  await windowOf(atlas, "22:00", "07:00");
  expect(await verdict(atlas, "2027-03-14T05:00:00Z")).toEqual({ active: true, end: "2027-03-14T12:00:00.000Z" }); // Sat 23:00 CST -> Sun 07:00 CDT
  expect(await verdict(atlas, "2026-11-01T04:00:00Z")).toEqual({ active: true, end: "2026-11-01T13:00:00.000Z" }); // Sat 23:00 CDT -> Sun 07:00 CST
  expect(await verdict(atlas, "2026-11-01T06:30:00Z")).toEqual({ active: true, end: "2026-11-01T13:00:00.000Z" }); // 01:30 CDT, first pass
  expect(await verdict(atlas, "2026-11-01T07:30:00Z")).toEqual({ active: true, end: "2026-11-01T13:00:00.000Z" }); // 01:30 CST, second pass
  await windowOf(atlas, "22:00", "02:30"); // the end time does not exist on the spring night: ends when the clock jumps past it
  expect(await verdict(atlas, "2027-03-14T05:00:00Z")).toEqual({ active: true, end: "2027-03-14T08:00:00.000Z" });
  await windowOf(atlas, "22:00", "01:30"); // the end time happens twice on the fall night: ends at its first pass
  expect(await verdict(atlas, "2026-11-01T04:00:00Z")).toEqual({ active: true, end: "2026-11-01T06:30:00.000Z" });
});

test("clock changes: a whole-day window on the changing day ends at local midnight", async () => {
  const { atlas } = await household();
  await windowOf(atlas, "22:00", "22:00", ["sun"]);
  expect(await verdict(atlas, "2027-03-14T17:00:00Z")).toEqual({ active: true, end: "2027-03-15T05:00:00.000Z" }); // Sun noon CDT -> Mon 00:00 CDT
  expect(await verdict(atlas, "2026-11-01T18:00:00Z")).toEqual({ active: true, end: "2026-11-02T06:00:00.000Z" }); // Sun noon CST -> Mon 00:00 CST
  await windowOf(atlas, "22:00", "22:00", ["sat"]);
  expect(await verdict(atlas, "2026-10-31T17:00:00Z")).toEqual({ active: true, end: "2026-11-01T05:00:00.000Z" }); // Sat noon CDT -> Sun 00:00 CDT
});

test("a held notice is released once, at 07:00 local, after each clock change", async () => {
  for (const [held, before, at] of [["2027-03-14T05:00:00Z", "2027-03-14T11:59:00Z", "2027-03-14T12:00:00Z"], ["2026-11-01T04:00:00Z", "2026-11-01T12:59:00Z", "2026-11-01T13:00:00Z"]] as const) {
    resetDb();
    const { atlas } = await household();
    await windowOf(atlas, "22:00", "07:00");
    setSystemTime(new Date(held));
    await trigger("mail.reply_arrived", {}, { personId: atlas.row.id });
    expect(types(atlas.row)).toEqual([]);
    setSystemTime(new Date(before));
    await deliverHeldNotifications();
    expect(types(atlas.row)).toEqual([]);
    setSystemTime(new Date(at));
    await deliverHeldNotifications();
    await deliverHeldNotifications();
    setSystemTime(new Date(new Date(at).getTime() + 60_000));
    await deliverHeldNotifications();
    expect(types(atlas.row)).toEqual(["mail.reply_arrived"]);
  }
});

test("an empty or unknown time zone falls back to the host's clock", async () => {
  const sage = await signedIn("Sage");
  const atlas = await signedIn("Atlas", sage.client);
  const own = `person:${atlas.row.id}`;
  await put(atlas.client, own, "time.time_zone", "Not/AZone"); // refused or ignored, either way the host zone applies
  await put(atlas.client, own, "time.time_zone", "");
  await windowOf(atlas, "22:00", "07:00");
  const { quietHours } = await import("@/lib/notifications");
  const got = quietHours(atlas.row, new Date(2026, 10, 10, 23, 0));
  expect(got.active).toBe(true);
  expect(got.endAt.getTime()).toBe(new Date(2026, 10, 11, 7, 0).getTime());
});
