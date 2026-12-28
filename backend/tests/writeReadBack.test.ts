// A write is confirmed only after the store is read back: a trigger that silently drops the write stands in for one that did not take.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { sql } from "drizzle-orm";
import { resetDb } from "./reset-db";
import { createBenchPeople } from "../scripts/bench/conversationRunner";
import { db } from "@/db";
import { runListAction } from "@/lib/listActions";
import { runReminderAction } from "@/lib/reminderActions";
import { runAlarmAction } from "@/lib/alarmActions";
import { handleAlarmChat } from "@/lib/alarmChat";
import { createAlarm } from "@/lib/alarms";
import { scheduleCoreJob } from "@/lib/scheduler";
import { runPlugin } from "@/lib/plugins";
import { createTurnSchedule, listTurnSchedules, setTurnSchedulePaused, updateTurnSchedule } from "@/lib/schedules/turnSchedules";

let people: ReturnType<typeof createBenchPeople>;
const triggers: string[] = [];
function drop(op: "INSERT" | "UPDATE", table: "lists" | "scheduled_jobs" | "scheduled_tasks" | "alarms"): void {
  const name = `drop_${op}_${table}`;
  db.run(sql.raw(`CREATE TRIGGER ${name} BEFORE ${op} ON ${table} BEGIN SELECT RAISE(IGNORE); END`));
  triggers.push(name);
}
beforeEach(() => {
  resetDb();
  people = createBenchPeople();
});
afterEach(() => {
  for (const name of triggers.splice(0)) db.run(sql.raw(`DROP TRIGGER IF EXISTS ${name}`));
});

const UNSAVED = " I could not confirm it was saved.";
const list = (input: Parameters<typeof runListAction>[2]) => runListAction(people.owner, "adult", input);
function groceries(): void {
  expect(list({ action: "create_list", name: "Groceries" }).ok).toBe(true);
  expect(list({ action: "add_items", list: "Groceries", items: ["milk"] }).ok).toBe(true);
}

describe("lists", () => {
  test("writes that took keep the plain confirmation", () => {
    groceries();
    expect(list({ action: "check_items", list: "Groceries", items: ["milk"] }).reply).toBe("I updated the items.");
    expect(list({ action: "clear_done", list: "Groceries" }).reply).toBe("I cleared the completed items.");
    expect(list({ action: "add_items", list: "Groceries", items: ["eggs"] }).reply).toBe("I added the items.");
    expect(list({ action: "remove_items", list: "Groceries", items: ["eggs"] }).reply).toBe("Removed 1 item.");
    expect(list({ action: "rename_list", list: "Groceries", name: "Food" }).reply).toBe("I renamed the list.");
    expect(list({ action: "delete_list", list: "Food" }).reply).toBe("I deleted the list.");
  });
  test("a new list that is not in the store", () => {
    drop("INSERT", "lists");
    expect(list({ action: "create_list", name: "Groceries" }).reply).toBe(`I created the list.${UNSAVED}`);
  });
  for (const [input, reply] of [
    [{ action: "add_items", items: ["eggs"] }, `I added the items.${UNSAVED}`],
    [{ action: "check_items", items: ["milk"] }, `I updated the items.${UNSAVED}`],
    [{ action: "edit_item", items: ["milk"], name: "oat milk" }, `I updated the items.${UNSAVED}`],
    [{ action: "rename_list", name: "Food" }, `I renamed the list.${UNSAVED}`],
    [{ action: "remove_items", items: ["milk"] }, "Removed 1 item. It is still showing on the list."],
    [{ action: "delete_list" }, "I deleted the list. It is still showing on the list."],
  ] as const) {
    test(`${input.action} that did not take is said`, () => {
      groceries();
      drop("UPDATE", "lists");
      expect(list({ list: "Groceries", ...input } as Parameters<typeof runListAction>[2]).reply).toBe(reply);
    });
  }
});

describe("reminders", () => {
  const remind = () => expect(scheduleCoreJob(people.owner, "reminders.fire", new Date(Date.now() + 7_200_000).toISOString(), { task: "Call Nadia" }).ok).toBe(true);
  for (const [action, payload, tail] of [
    ["delete_reminder", {}, " It is still showing in your reminders."],
    ["complete_reminder", {}, " It is still showing in your reminders."],
    ["snooze_reminder", { minutes: 5 }, UNSAVED],
    ["edit_reminder", { task: "Call Nova" }, UNSAVED],
  ] as const) {
    test(`${action} that did not take is said`, () => {
      remind();
      drop("UPDATE", "scheduled_jobs");
      expect(runReminderAction(people.owner, action, { reminder: "Call Nadia", ...payload }).reply.endsWith(tail)).toBe(true);
    });
    test(`${action} that took adds nothing`, () => {
      remind();
      const reply = runReminderAction(people.owner, action, { reminder: "Call Nadia", ...payload }).reply;
      expect(reply).not.toContain("still showing");
      expect(reply).not.toContain("could not confirm");
    });
  }
});

describe("alarms", () => {
  const make = () => expect(createAlarm(people.owner, { time: "06:30", days: [1, 2, 3, 4, 5], label: "work" }).ok).toBe(true);
  for (const [action, text, tail] of [
    ["delete_alarm", "work", " It is still showing in your alarms."],
    ["disable_alarm", "work", UNSAVED],
    ["skip_next_alarm", "work", UNSAVED],
    ["edit_alarm", "work to 7:15 am", UNSAVED],
  ] as const) {
    test(`${action} that did not take is said`, () => {
      make();
      drop("UPDATE", "alarms");
      expect(runAlarmAction(people.owner, action, text).reply.endsWith(tail)).toBe(true);
    });
    test(`${action} that took adds nothing`, () => {
      make();
      const reply = runAlarmAction(people.owner, action, text).reply;
      expect(reply).not.toContain("still showing");
      expect(reply).not.toContain("could not confirm");
    });
  }
  for (const [name, words, table] of [["one-time", "set 6:30 am", "scheduled_jobs"], ["repeating", "set 6:30 am on weekdays", "alarms"]] as const) {
    test(`a new ${name} alarm that is not in the store`, () => {
      drop("INSERT", table);
      expect(handleAlarmChat(people.owner, words).task.endsWith(UNSAVED)).toBe(true);
    });
    test(`a new ${name} alarm that took adds nothing`, () => {
      expect(handleAlarmChat(people.owner, words).task).not.toContain("could not confirm");
    });
  }
  test("a cancel that did not take is said", () => {
    handleAlarmChat(people.owner, "set 6:30 am");
    drop("UPDATE", "scheduled_jobs");
    expect(handleAlarmChat(people.owner, "cancel 6:30 am").task.endsWith(" It is still showing in your alarms.")).toBe(true);
  });
});

describe("the remind package", () => {
  const run = async (args: Record<string, unknown>) => {
    const result = await runPlugin("remind", people.owner, args);
    return result.ok ? (result.value as unknown as { reply: { text: string } }).reply.text : "";
  };
  const shopping = () => run({ action: "add_items", expression: "milk" });
  test("a shopping add that took keeps its sentence", async () => {
    expect(await shopping()).toBe("Added milk to your shopping list.");
  });
  test("a shopping add that did not take is said", async () => {
    await shopping();
    drop("UPDATE", "lists");
    expect(await shopping()).toBe(`Added milk to your shopping list.${UNSAVED}`);
  });
  test("a new reminder that is not in the store is never confirmed", async () => {
    drop("INSERT", "scheduled_jobs");
    const result = await runPlugin("remind", people.owner, { expression: "call Nadia in 2 hours" });
    expect(result.ok).toBe(false);
  });
});

describe("timers and scheduled messages", () => {
  const timer = () => runPlugin("timer", people.owner, { expression: "10 minutes" });
  const task = () => createTurnSchedule({ person: people.owner, text: "Tell me the news", time: "08:00", days: [1, 2, 3, 4, 5] });
  const made = () => {
    const result = task();
    if (!result.ok) throw new Error(result.text);
    return result.task.id;
  };
  test("a timer that took is confirmed", async () => {
    expect((await timer()).ok).toBe(true);
  });
  test("a timer that is not in the store is never confirmed", async () => {
    drop("INSERT", "scheduled_jobs");
    expect((await timer()).ok).toBe(false);
  });
  test("a new scheduled message that is not in the store is never confirmed", () => {
    drop("INSERT", "scheduled_tasks");
    expect(task()).toMatchObject({ ok: false, text: expect.stringContaining("could not confirm") });
    expect(listTurnSchedules(people.owner.id)).toHaveLength(0);
  });
  test("a change or a hold that did not take is said", () => {
    const id = made();
    drop("UPDATE", "scheduled_tasks");
    expect(updateTurnSchedule(people.owner.id, id, { text: "Tell me the weather" })).toMatchObject({ ok: false, text: expect.stringContaining("could not confirm") });
    expect(setTurnSchedulePaused(people.owner.id, id, true)).toMatchObject({ ok: false, text: expect.stringContaining("could not confirm") });
  });
});
