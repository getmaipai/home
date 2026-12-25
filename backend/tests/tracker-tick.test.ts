// Who ticked a tracker check, and when: every check toggle writes one append-only TrackerTick (spec record) whose person is the signed-in
// session, never the request body. Driven through the real routes and the assistant's tracker_tick action.
import { beforeEach, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { people, trackerTicks } from "@/db/schema";
import { TestClient } from "./client";
import { resetDb } from "./reset-db";
import { addRow, createTracker } from "@/lib/trackerStore";
import { runAssistantTool } from "@/lib/assistant/tool";
import { erasePersonData } from "@/lib/personLifecycle";
import { createGoal, markPracticeDone } from "@/lib/goalStore";

// The shape of the spec's TrackerTick record, held locally until the spec pin that carries it lands (a separate change).
const TrackerTick = z.object({
  id: z.string().regex(/^tick-[a-z0-9]{6,}$/), row_id: z.string().min(1), column_id: z.string().min(1),
  value: z.union([z.boolean(), z.number(), z.string().max(200)]), person_id: z.string().regex(/^person-[a-z0-9]{6,}$/),
  provenance: z.object({ source_kind: z.enum(["session", "imported", "automation"]), engine: z.string().min(1) }).strict(),
  clock: z.object({ created_at: z.string(), updated_at: z.string(), hlc: z.string().regex(/^[0-9]+:[0-9]+:[a-z0-9]{6,}$/) }).strict(),
}).strict();

type Person = typeof people.$inferSelect;
let owner: TestClient;
let sage: Person;

async function member(role: string, name: string): Promise<{ client: TestClient; person: Person }> {
  const made = await owner.post("/api/people", { displayName: name, role, secret: "correcthorse" });
  expect(made.status).toBe(201);
  const id = ((await made.json()) as { id: string }).id;
  const client = new TestClient();
  await client.post("/api/auth/verify-secret", { personId: id, secret: "correcthorse" });
  return { client, person: db.select().from(people).where(eq(people.id, id)).get()! };
}
const json = async <T = any>(res: Response): Promise<T> => (await res.json()) as T;
const must = <T extends { ok: boolean }>(result: T): Extract<T, { ok: true }> => {
  if (!result.ok) throw new Error(`expected ok, got ${JSON.stringify(result)}`);
  return result as Extract<T, { ok: true }>;
};

/** A chore chart with one row for Pippa and one for Sage; returns the ids a test needs. */
async function chart(pippa: Person) {
  const t = must(createTracker(sage, { title: "Chores", scope: "household", columns: [{ name: "Chore", kind: "text" }, { name: "Who", kind: "person" }, { name: "Done", kind: "check" }] })).value;
  const [chore, who, done] = t.columns.map((c) => c.id) as [string, string, string];
  const pippaRow = must(addRow(sage, t.id, { [chore]: "Dishes", [who]: pippa.id })).value;
  const sageRow = must(addRow(sage, t.id, { [chore]: "Bins", [who]: sage.id })).value;
  return { t, chore, who, done, pippaRow, sageRow };
}

beforeEach(async () => {
  resetDb();
  owner = new TestClient();
  expect((await owner.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" })).status).toBe(201);
  sage = db.select().from(people).where(eq(people.displayName, "Sage")).get()!;
});

describe("tracker tick history", () => {
  test("a check toggle writes one tick that is a valid spec record with the session person", async () => {
    const { client: kid, person: pippa } = await member("child", "Pippa");
    const { t, done, pippaRow } = await chart(pippa);
    const res = await kid.request(`/api/trackers/${t.id}/rows/${pippaRow.id}`, { method: "PATCH", body: { cells: { [done]: true } } });
    expect(res.status).toBe(200);
    const history = await json<Array<Record<string, any>>>(await kid.get(`/api/trackers/${t.id}/ticks`));
    expect(history).toHaveLength(1);
    const tick = history[0]!;
    expect(tick.row_id).toBe(pippaRow.id);
    expect(tick.column_id).toBe(done);
    expect(tick.value).toBe(true);
    expect(tick.person_id).toBe(pippa.id);
    expect(tick.person_name).toBe("Pippa");
    expect(tick.id).toMatch(/^tick-[a-z0-9]{6,}$/);
    const { person_name: _name, ...record } = tick;
    expect(TrackerTick.safeParse(record).success).toBe(true);
  });

  test("a person_id in the request body is ignored: the tick is the session's", async () => {
    const { t, done, sageRow } = await chart((await member("child", "Pippa")).person);
    const { client: teen, person: nova } = await member("teen", "Nova");
    const res = await teen.request(`/api/trackers/${t.id}/rows/${sageRow.id}`, { method: "PATCH", body: { cells: { [done]: true }, person_id: sage.id, personId: sage.id } });
    expect(res.status).toBe(200);
    const [tick] = await json<Array<Record<string, any>>>(await teen.get(`/api/trackers/${t.id}/ticks`));
    expect(tick!.person_id).toBe(nova.id);
    expect(tick!.person_id).not.toBe(sage.id);
    expect(db.select().from(trackerTicks).all().every((r) => r.personId === nova.id)).toBe(true);
  });

  test("a child cannot forge a tick on another person's row", async () => {
    const { client: kid, person: pippa } = await member("child", "Pippa");
    const { t, done, sageRow } = await chart(pippa);
    const res = await kid.request(`/api/trackers/${t.id}/rows/${sageRow.id}`, { method: "PATCH", body: { cells: { [done]: true } } });
    expect(res.status).toBe(404);
    expect(db.select().from(trackerTicks).all()).toHaveLength(0);
  });

  test("an untick is another record with the cleared value; the history keeps both, newest first", async () => {
    const { t, done, sageRow } = await chart((await member("child", "Pippa")).person);
    await owner.request(`/api/trackers/${t.id}/rows/${sageRow.id}`, { method: "PATCH", body: { cells: { [done]: true } } });
    await owner.request(`/api/trackers/${t.id}/rows/${sageRow.id}`, { method: "PATCH", body: { cells: { [done]: false } } });
    await owner.request(`/api/trackers/${t.id}/rows/${sageRow.id}`, { method: "PATCH", body: { cells: { [done]: true } } });
    await owner.request(`/api/trackers/${t.id}/rows/${sageRow.id}`, { method: "PATCH", body: { cells: { [done]: null } } });
    const history = await json<Array<Record<string, any>>>(await owner.get(`/api/trackers/${t.id}/ticks`));
    expect(history.map((h) => h.value)).toEqual([false, true, false, true]);
    expect(new Set(history.map((h) => h.id)).size).toBe(4);
    expect(history.every((h) => h.value !== null)).toBe(true);
  });

  test("setting a check to the value it already has, or editing a text cell, writes no tick", async () => {
    const { t, chore, done, sageRow } = await chart((await member("child", "Pippa")).person);
    await owner.request(`/api/trackers/${t.id}/rows/${sageRow.id}`, { method: "PATCH", body: { cells: { [chore]: "Bins and recycling" } } });
    await owner.request(`/api/trackers/${t.id}/rows/${sageRow.id}`, { method: "PATCH", body: { cells: { [done]: false } } });
    expect(db.select().from(trackerTicks).all()).toHaveLength(0);
    await owner.request(`/api/trackers/${t.id}/rows/${sageRow.id}`, { method: "PATCH", body: { cells: { [done]: true } } });
    await owner.request(`/api/trackers/${t.id}/rows/${sageRow.id}`, { method: "PATCH", body: { cells: { [done]: true } } });
    expect(db.select().from(trackerTicks).all()).toHaveLength(1);
  });

  test("a child reads the history of her own rows only", async () => {
    const { client: kid, person: pippa } = await member("child", "Pippa");
    const { t, done, pippaRow, sageRow } = await chart(pippa);
    await owner.request(`/api/trackers/${t.id}/rows/${sageRow.id}`, { method: "PATCH", body: { cells: { [done]: true } } });
    await kid.request(`/api/trackers/${t.id}/rows/${pippaRow.id}`, { method: "PATCH", body: { cells: { [done]: true } } });
    const own = await json<Array<Record<string, any>>>(await kid.get(`/api/trackers/${t.id}/ticks`));
    expect(own.map((h) => h.row_id)).toEqual([pippaRow.id]);
    const all = await json<Array<Record<string, any>>>(await owner.get(`/api/trackers/${t.id}/ticks`));
    expect(all).toHaveLength(2);
  });

  test("a personal tracker's history is its owner's alone", async () => {
    const t = must(createTracker(sage, { title: "Habits", scope: "person", columns: [{ name: "Habit", kind: "text" }, { name: "Done", kind: "check" }] })).value;
    const [habit, done] = t.columns.map((c) => c.id) as [string, string];
    const row = must(addRow(sage, t.id, { [habit]: "Walk" })).value;
    await owner.request(`/api/trackers/${t.id}/rows/${row.id}`, { method: "PATCH", body: { cells: { [done]: true } } });
    const { client: other } = await member("adult", "Marlow");
    expect((await other.get(`/api/trackers/${t.id}/ticks`)).status).toBe(404);
    expect((await owner.get(`/api/trackers/${t.id}/ticks`)).status).toBe(200);
  });

  test("the assistant's tracker_tick writes the tick for the person it acts for", async () => {
    const { t, chore, done, sageRow } = await chart((await member("child", "Pippa")).person);
    const out = await runAssistantTool({ actor: sage, args: { action: "tracker_tick", id: t.id, values: { [chore]: "Bins" } } as never, callId: "c1" });
    expect(JSON.stringify(out)).toContain("Ticked");
    const rows = db.select().from(trackerTicks).all();
    expect(rows).toHaveLength(1);
    expect(rows[0]!.rowId).toBe(sageRow.id);
    expect(rows[0]!.columnId).toBe(done);
    expect(rows[0]!.personId).toBe(sage.id);
  });

  test("a signed-out caller gets 401", async () => {
    const { t } = await chart((await member("child", "Pippa")).person);
    expect((await new TestClient().get(`/api/trackers/${t.id}/ticks`)).status).toBe(401);
  });

  test("a row added already ticked writes its tick, by the person who added it", async () => {
    const { t, chore, done } = await chart((await member("child", "Pippa")).person);
    const added = must(addRow(sage, t.id, { [chore]: "Laundry", [done]: true })).value;
    const rows = db.select().from(trackerTicks).where(eq(trackerTicks.rowId, added.id)).all();
    expect(rows).toHaveLength(1);
    expect(rows[0]!.personId).toBe(sage.id);
    expect(JSON.parse(rows[0]!.value)).toBe(true);
    must(addRow(sage, t.id, { [chore]: "Plants" }));
    expect(db.select().from(trackerTicks).all()).toHaveLength(1);
  });

  test("'Done today' on a goal writes the tick for that person", () => {
    const goal = must(createGoal(sage, { title: "Walk", why: "Health", practice: "Walk 2 km" } as never, new Date("2026-12-20T12:00:00"))).value;
    must(markPracticeDone(sage, goal.id, new Date("2026-12-20T12:00:00")));
    const rows = db.select().from(trackerTicks).all();
    expect(rows).toHaveLength(1);
    expect(rows[0]!.personId).toBe(sage.id);
  });

  test("erasing a person removes their ticks, so the history no longer names them", async () => {
    const { client: teen, person: nova } = await member("teen", "Nova");
    const { t, done, sageRow } = await chart((await member("child", "Pippa")).person);
    await teen.request(`/api/trackers/${t.id}/rows/${sageRow.id}`, { method: "PATCH", body: { cells: { [done]: true } } });
    await owner.request(`/api/trackers/${t.id}/rows/${sageRow.id}`, { method: "PATCH", body: { cells: { [done]: false } } });
    expect(await json<any[]>(await owner.get(`/api/trackers/${t.id}/ticks`))).toHaveLength(2);
    erasePersonData(nova.id, []);
    const after = await json<any[]>(await owner.get(`/api/trackers/${t.id}/ticks`));
    expect(after.map((h) => h.person_id)).toEqual([sage.id]);
    expect(JSON.stringify(after)).not.toContain("Nova");
  });
});
