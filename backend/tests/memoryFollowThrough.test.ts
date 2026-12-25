// MEM-09: one gentle follow-through a day, off by default, adults only.
import { afterEach, beforeEach, expect, setSystemTime, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { conversationTurns, conversations, memoryRecords, notificationDeliveries, people } from "@/db/schema";
import { listPending } from "@/lib/notifications";
import { registerNotificationCompanionResolver } from "@/lib/notificationCompanion";
import { sendFollowThrough as sendFollowThroughAt, runFollowThroughSweep as runFollowThroughSweepAt, turnOffFollowThrough, followThroughOn, muteFollowThroughItem } from "@/lib/memoryFollowThrough";
import { getSettingValueForPerson, setHouseholdSettingValue, setValue } from "@/lib/settings";
import { resetDb } from "./reset-db";
import type { PersonRow } from "@/types";

const NOON = new Date("2026-12-23T17:00:00.000Z"); // midday in New York
const AT = "2026-12-01T12:00:00.000Z";
let seq = 0;

function person(id: string, role: string, name = id): PersonRow {
  db.insert(people).values({ id, displayName: name, role, avatarSeed: id, source: "local", createdAt: AT, updatedAt: AT, hlc: "1:0:testnode" }).run();
  return row(id);
}
const row = (id: string) => db.select().from(people).where(eq(people.id, id)).get() as PersonRow;
function turnOn(p: PersonRow, on = true): void { expect(setValue(row(p.id), `person:${p.id}`, "memory.follow_through.enabled", on).ok).toBe(true); }
function commitment(personId: string, text: string, over: Partial<typeof memoryRecords.$inferInsert> = {}): string {
  const id = `mem-ft-${++seq}`;
  db.insert(memoryRecords).values({ id, recordKind: "memory", text, category: "commitment", tier: "episodic", status: "active", scope: "person", person: personId, source: "open_loop.chat", importance: 0.7, createdAt: new Date(Date.parse("2026-12-01T10:00:00.000Z") + seq * 60_000).toISOString(), lastUsedAt: AT, hlc: "1:0:testnode", ...over } as typeof memoryRecords.$inferInsert).run();
  return id;
}
function chat(personId: string, at: Date): void {
  const conv = `conv-ft-${++seq}`;
  db.insert(conversations).values({ id: conv, personId, surface: "chat", createdAt: at.toISOString(), updatedAt: at.toISOString(), hlc: "1:0:testnode" } as typeof conversations.$inferInsert).run();
  db.insert(conversationTurns).values({ id: `turn-ft-${seq}`, personId, surface: "chat", conversationId: conv, userText: "hi", replyText: "hello", source: "model", safetyAction: "allow", createdAt: at.toISOString(), hlc: "1:0:testnode" } as typeof conversationTurns.$inferInsert).run();
}
const sent = (personId: string) => db.select().from(notificationDeliveries).where(eq(notificationDeliveries.typeId, "memory.follow_through")).all().filter((r) => r.recipientId === personId);
const day = (n: number) => new Date(NOON.getTime() + n * 86_400_000);

// The notice rows are stamped with the system clock, so every call runs with the clock set to the
// moment it simulates; the test then gives the same answer on any real date.
const sendFollowThrough = (p: PersonRow, now: Date) => { setSystemTime(now); return sendFollowThroughAt(p, now); };
const runFollowThroughSweep = (now: Date) => { setSystemTime(now); return runFollowThroughSweepAt(now); };

afterEach(() => { setSystemTime(); });

beforeEach(() => {
  // Notice rows are stamped with the real clock, and "already today", the 7 day repeat and quiet hours all read those stamps.
  // Without a pinned clock these tests passed only on the day NOON names (2026-12-23).
  setSystemTime(NOON);
  resetDb();
  db.delete(people).run();
  setHouseholdSettingValue("household.quiet_hours.from", "21:00");
  setHouseholdSettingValue("household.quiet_hours.to", "07:00");
  setHouseholdSettingValue("time.time_zone", "America/New_York");
  registerNotificationCompanionResolver(() => ({ id: "nova", display_name: "Nova" }));
});

test("off by default: nothing is sent until the person turns it on", async () => {
  const sage = person("person-adult0000001", "owner", "Sage");
  commitment(sage.id, "Sage plans to call the dentist");
  expect(followThroughOn(sage)).toBe(false);
  expect(await sendFollowThrough(sage, NOON)).toBe("off");
  expect(await runFollowThroughSweep(NOON)).toBe(0);
  expect(sent(sage.id)).toHaveLength(0);
});

test("on: one notice a day at most, in the companion's voice, naming the item", async () => {
  const sage = person("person-adult0000001", "owner", "Sage");
  commitment(sage.id, "Sage plans to call the dentist");
  commitment(sage.id, "Sage plans to paint the fence");
  turnOn(sage);
  expect(await sendFollowThrough(sage, NOON)).toBe("sent");
  expect(await sendFollowThrough(sage, new Date(NOON.getTime() + 3_600_000))).toBe("already_today");
  expect(sent(sage.id)).toHaveLength(1);
  const text = listPending(row(sage.id))[0]!.text;
  expect(text).toContain("Nova here.");
  expect(text).toContain("you planned to call the dentist"); // the oldest open one
  expect(text).toContain("How is it going?");
});

test("skips a day the person already chatted, and asks the next day", async () => {
  const sage = person("person-adult0000001", "owner", "Sage");
  commitment(sage.id, "Sage plans to call the dentist");
  turnOn(sage);
  chat(sage.id, new Date(NOON.getTime() - 3_600_000));
  expect(await sendFollowThrough(sage, NOON)).toBe("chatted_today");
  expect(await sendFollowThrough(sage, day(1))).toBe("sent");
});

test("quiet hours hold it back, and it goes out once they end", async () => {
  const sage = person("person-adult0000001", "owner", "Sage");
  commitment(sage.id, "Sage plans to call the dentist");
  turnOn(sage);
  const night = new Date("2026-12-24T03:00:00.000Z"); // 22:00 in New York
  expect(await sendFollowThrough(sage, night)).toBe("quiet_hours");
  expect(sent(sage.id)).toHaveLength(0);
  expect(await sendFollowThrough(sage, day(1))).toBe("sent");
});

test("never the same item twice inside 7 days", async () => {
  const sage = person("person-adult0000001", "owner", "Sage");
  commitment(sage.id, "Sage plans to call the dentist");
  turnOn(sage);
  expect(await sendFollowThrough(sage, NOON)).toBe("sent");
  for (const n of [1, 3, 6]) expect(await sendFollowThrough(sage, day(n))).toBe("nothing_to_ask");
  expect(await sendFollowThrough(sage, day(8))).toBe("sent");
});

test("adults only: a teen or a child never gets one even with the switch on", async () => {
  const teen = person("person-teen00000001", "teen", "Bramble");
  const child = person("person-child0000001", "child", "Pippa");
  for (const p of [teen, child]) { commitment(p.id, `${p.displayName} plans to read a book`); turnOn(p); }
  expect(await sendFollowThrough(teen, NOON)).toBe("not_adult");
  expect(await sendFollowThrough(child, NOON)).toBe("not_adult");
  expect(await runFollowThroughSweep(NOON)).toBe(0);
});

test("never another person's item, and never health or money", async () => {
  const sage = person("person-adult0000001", "owner", "Sage");
  person("person-adult0000002", "adult", "Marlow");
  const marlows = commitment("person-adult0000002", "Marlow plans to call the plumber");
  commitment(sage.id, "Sage plans to ask Marlow about the trip");
  commitment(sage.id, "Sage plans to book a surgery date");
  commitment(sage.id, "Sage plans to pay off the loan");
  commitment(sage.id, "Sage plans to call the dentist", { scope: "household" });
  commitment(sage.id, "Sage plans to wash the car", { dueAt: day(3).toISOString() }); // dated ahead: a reminder's job
  turnOn(sage);
  expect(await sendFollowThrough(sage, NOON)).toBe("nothing_to_ask");
  commitment(sage.id, "Sage plans to sand the deck");
  expect(await sendFollowThrough(sage, NOON)).toBe("sent");
  expect(sent(sage.id)[0]!.memoryIds).not.toContain(marlows);
  expect(listPending(row(sage.id))[0]!.text).toContain("sand the deck");
});

test("a typed companion name leads the line once, with no second 'here'", async () => {
  const sage = person("person-adult0000001", "owner", "Sage");
  commitment(sage.id, "Sage plans to call the dentist");
  turnOn(sage);
  expect(setValue(row(sage.id), `person:${sage.id}`, "persona.assistant_name", "Juniper").ok).toBe(true);
  expect(await sendFollowThrough(sage, NOON)).toBe("sent");
  expect(listPending(row(sage.id))[0]!.text).toBe("Juniper: Last time you mentioned you planned to call the dentist. How is it going?");
});

test("turning the setting off stops it, and one person's switch never touches another's", async () => {
  const sage = person("person-adult0000001", "owner", "Sage");
  const marlow = person("person-adult0000002", "adult", "Marlow");
  commitment(sage.id, "Sage plans to call the dentist");
  commitment(marlow.id, "Marlow plans to sort the garage");
  turnOn(sage); turnOn(marlow);
  expect(turnOffFollowThrough(row(sage.id))).toBe(true);
  expect(getSettingValueForPerson(sage.id, "memory.follow_through.enabled")).toBe(false);
  expect(getSettingValueForPerson(marlow.id, "memory.follow_through.enabled")).toBe(true);
  expect(await runFollowThroughSweep(NOON)).toBe(1);
  expect(sent(sage.id)).toHaveLength(0);
  expect(sent(marlow.id)).toHaveLength(1);
});

test("'stop asking me about that' mutes the one item for good, and only for that person's own notice", async () => {
  const sage = person("person-adult0000001", "owner", "Sage");
  const marlow = person("person-adult0000002", "adult", "Marlow");
  commitment(sage.id, "Sage plans to call the dentist");
  commitment(sage.id, "Sage plans to sand the deck");
  commitment(marlow.id, "Marlow plans to sort the garage");
  turnOn(sage); turnOn(marlow);
  expect(await sendFollowThrough(sage, NOON)).toBe("sent");
  const notice = sent(sage.id)[0]!;
  expect(muteFollowThroughItem(row(marlow.id), notice.id).ok).toBe(false); // not Marlow's notice
  expect(muteFollowThroughItem(row(sage.id), "notif-missing").ok).toBe(false);
  expect(muteFollowThroughItem(row(sage.id), notice.id).ok).toBe(true);
  setSystemTime(day(8)); // the notice rows are stamped with the real clock
  expect(await sendFollowThrough(sage, day(8))).toBe("sent"); // past 7 days: the other item, never the muted one
  expect(listPending(row(sage.id))[0]!.text).toContain("sand the deck");
  setSystemTime(day(10));
  expect(await sendFollowThrough(sage, day(10))).toBe("nothing_to_ask");
  expect(await sendFollowThrough(marlow, NOON)).toBe("sent");
});

test("the notice view says it can be turned off or muted, and only this type does", async () => {
  const sage = person("person-adult0000001", "owner", "Sage");
  commitment(sage.id, "Sage plans to call the dentist");
  turnOn(sage);
  await sendFollowThrough(sage, NOON);
  const view = listPending(row(sage.id))[0]!;
  expect(view.actions).toEqual(["follow_through_off", "follow_through_mute"]);
});
