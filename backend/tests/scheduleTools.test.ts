// AUTO-06: list, change and hold a scheduled message by chat, by title or id, through the same store as the Scheduled screen.
import { beforeEach, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { people, scheduledTasks } from "@/db/schema";
import { assistantToolSpec, assistantVerdict, runAssistantTool } from "@/lib/assistant/tool";
import { createTurnSchedule, listTurnSchedules } from "@/lib/schedules/turnSchedules";
import type { PersonRow } from "@/types";
import { resetDb } from "./reset-db";

const NOW = new Date("2026-11-06T12:00:00.000Z");
const stamp = NOW.toISOString();
const ZONE = "America/New_York";
const personRow = (id: string, role: "owner" | "adult" | "child") => { db.insert(people).values({ id, displayName: id, role, avatarSeed: id, source: "local", createdAt: stamp, updatedAt: stamp, hlc: "1:0:testnode" }).run(); return db.select().from(people).where(eq(people.id, id)).get()! as PersonRow; };
let sage: PersonRow, nova: PersonRow, kid: PersonRow;
const make = (who: PersonRow, text: string, time = "07:00", days = [1]) => {
  const made = createTurnSchedule({ person: { id: who.id, role: who.role as "owner" }, text, time, days, zone: ZONE, now: NOW });
  if (!made.ok) throw new Error(made.text);
  return made.task.id;
};
const run = (actor: PersonRow, args: Record<string, unknown>) => runAssistantTool({ actor, args: args as never, callId: "c1" });
const textOf = (out: Awaited<ReturnType<typeof run>>) => (out.status === "succeeded" ? out.result?.reply?.text : out.userMessage) ?? "";
const verdict = (actor: PersonRow, args: Record<string, unknown>) => assistantVerdict({ actor, args: args as never, tainted: false, adult: true, sources: [] });

beforeEach(() => {
  resetDb(); db.delete(people).run();
  sage = personRow("person-sagemarlow1", "owner"); nova = personRow("person-novamarlow2", "adult"); kid = personRow("person-kidmarlow3", "child");
});

describe("schedule_list", () => {
  test("lists only the person's own, paused ones included, and needs no card", async () => {
    const own = make(sage, "Tell me the weather");
    make(nova, "Nova's secret check");
    await run(sage, { action: "schedule_update", id: own, paused: true });
    const out = await run(sage, { action: "schedule_list" });
    expect(out.status).toBe("succeeded");
    expect(textOf(out)).toContain("Tell me the weather");
    expect(textOf(out)).toContain("paused");
    expect(textOf(out)).not.toContain("Nova's secret check");
    expect(verdict(sage, { action: "schedule_list" })).toEqual({ allow: true });
  });
  test("says so when there is nothing", async () => {
    expect(textOf(await run(sage, { action: "schedule_list" }))).toContain("no scheduled");
  });
  test("the action names are in the one assistant tool, not a new tool", () => {
    const spec = assistantToolSpec();
    const actions = (spec.args as any).properties.action.enum as string[];
    expect(actions).toContain("schedule_list");
    expect(actions).toContain("schedule_update");
  });
});

describe("schedule_update", () => {
  test("a title match changes the time, days and message through the shared store", async () => {
    const id = make(sage, "Tell me the weather");
    const out = await run(sage, { action: "schedule_update", match: "weather", time: "18:30", days: [3], message: "Tell me the weather and the tide" });
    expect(out.status).toBe("succeeded");
    const task = listTurnSchedules(sage.id, NOW)[0]!;
    expect(task).toMatchObject({ id, text: "Tell me the weather and the tide", time: "18:30", days: [3] });
  });
  test("an id works the same, and pause then resume flips the state", async () => {
    const id = make(sage, "Tell me the weather");
    await run(sage, { action: "schedule_update", id, paused: true });
    expect(listTurnSchedules(sage.id, NOW)[0]!.state).toBe("paused");
    await run(sage, { action: "schedule_update", id, paused: false });
    expect(listTurnSchedules(sage.id, NOW)[0]!.state).toBe("active");
  });
  test("the same validation as the screen: a bad time is refused and nothing changes", async () => {
    make(sage, "Tell me the weather");
    const out = await run(sage, { action: "schedule_update", match: "weather", time: "25:99", days: [1] });
    expect(out.status).toBe("failed");
    expect(listTurnSchedules(sage.id, NOW)[0]!.time).toBe("07:00");
  });
  test("two matches change nothing and come back as a plain list to ask the person", async () => {
    make(sage, "Check the river level"); make(sage, "Check the river bridge");
    const out = await run(sage, { action: "schedule_update", match: "river", paused: true });
    expect(out.status).toBe("succeeded");
    expect(textOf(out)).toContain("Check the river level");
    expect(textOf(out)).toContain("Check the river bridge");
    expect(textOf(out).toLowerCase()).toContain("which");
    expect(listTurnSchedules(sage.id, NOW).every((task) => task.state === "active")).toBe(true);
    expect(verdict(sage, { action: "schedule_update", match: "river", paused: true })).toEqual({ allow: true });
  });
  test("no match says so and changes nothing", async () => {
    make(sage, "Tell me the weather");
    const out = await run(sage, { action: "schedule_update", match: "tide", paused: true });
    expect(textOf(out).toLowerCase()).toContain("no scheduled");
    expect(listTurnSchedules(sage.id, NOW)[0]!.state).toBe("active");
  });
  test("a unique change asks the person first on a card that names it", () => {
    make(sage, "Tell me the weather");
    const v = verdict(sage, { action: "schedule_update", match: "weather", paused: true });
    expect(v.allow).toBe(false);
    expect(v.allow === false && "prompt" in v ? v.prompt : "").toContain("Tell me the weather");
  });
});

describe("schedule ownership", () => {
  test("another adult can neither see, match nor change it, by id or by title", async () => {
    const id = make(sage, "Tell me the weather");
    for (const args of [{ id, paused: true }, { match: "weather", paused: true }, { id, message: "hijacked" }]) {
      const out = await run(nova, { action: "schedule_update", ...args });
      expect(textOf(out).toLowerCase()).toContain("no scheduled");
    }
    expect(textOf(await run(nova, { action: "schedule_list" }))).not.toContain("weather");
    expect(listTurnSchedules(sage.id, NOW)[0]).toMatchObject({ state: "active", text: "Tell me the weather" });
  });
  test("a child cannot change an adult's schedule, nor get the tool at all", async () => {
    const id = make(sage, "Tell me the weather");
    expect(verdict(kid, { action: "schedule_update", id, paused: true })).toEqual({ allow: false, reason: "not_available" });
    expect(assistantVerdict({ actor: kid, args: { action: "schedule_list" }, tainted: false, adult: false, sources: [] })).toEqual({ allow: false, reason: "not_available" });
    const out = await run(kid, { action: "schedule_update", id, paused: true });
    expect(textOf(out)).not.toBe("");
    expect(db.select().from(scheduledTasks).where(eq(scheduledTasks.id, id)).get()!.state).toBe("active");
  });
});
