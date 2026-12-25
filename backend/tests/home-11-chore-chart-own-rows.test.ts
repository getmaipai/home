// HOME-11 slice 2: a child sees and ticks only their own chores (rows whose person cell is them), adults see all, and the assistant ticks a
// row by what it says. Same store and routes as tests/trackers.test.ts; nothing new is stored.
import { beforeEach, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { people } from "@/db/schema";
import { TestClient } from "./client";
import { resetDb } from "./reset-db";
import { addRow, createTracker, getTracker, listTrackers, trackerCsv, updateRow } from "@/lib/trackerStore";
import { assistantVerdict, runAssistantTool } from "@/lib/assistant/tool";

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
const must = <T extends { ok: boolean }>(result: T): Extract<T, { ok: true }> => {
  if (!result.ok) throw new Error(`expected ok, got ${JSON.stringify(result)}`);
  return result as Extract<T, { ok: true }>;
};

beforeEach(async () => {
  resetDb();
  owner = new TestClient();
  expect((await owner.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" })).status).toBe(201);
  sage = db.select().from(people).where(eq(people.displayName, "Sage")).get()!;
});

async function chart() {
  const kid1 = await member("child", "Pippa");
  const kid2 = await member("child", "Bruno");
  const t = must(createTracker(sage, { starter: "chore_chart" })).value;
  const [chore, who, day, done] = t.columns.map((c) => c.id) as [string, string, string, string];
  const dishes = must(addRow(sage, t.id, { Chore: "Dishes", Who: "Pippa", Day: "Mon" })).value;
  const bins = must(addRow(sage, t.id, { Chore: "Bins", Who: "Bruno", Day: "Tue" })).value;
  const lawn = must(addRow(sage, t.id, { Chore: "Lawn", Day: "Sat" })).value;
  return { kid1, kid2, t, chore, who, day, done, dishes, bins, lawn };
}

describe("a child sees and ticks only their own chores", () => {
  test("the page, the list count and the export show a child only rows that name them; an adult sees all", async () => {
    const c = await chart();
    expect(must(getTracker(sage, c.t.id)).value.rows).toHaveLength(3);
    const own = must(getTracker(c.kid1.person, c.t.id)).value;
    expect(own.rows.map((r) => r.cells[c.chore])).toEqual(["Dishes"]);
    expect(own.row_count).toBe(1);
    expect(listTrackers(c.kid1.person)[0]?.row_count).toBe(1);
    expect(listTrackers(sage)[0]?.row_count).toBe(3);
    const csv = must(trackerCsv(c.kid1.person, c.t.id)).value.csv;
    expect(csv).toContain("Dishes");
    expect(csv).not.toContain("Bins");
    expect(csv).not.toContain("Lawn");
    const seen = await (await c.kid2.client.get(`/api/trackers/${c.t.id}`)).json() as { rows: { cells: Record<string, unknown> }[] };
    expect(seen.rows.map((r) => r.cells[c.chore])).toEqual(["Bins"]);
  });

  test("a child ticks their own chore, and another child's or an unassigned one is not found", async () => {
    const c = await chart();
    const tick = (client: TestClient, rowId: string) => client.request(`/api/trackers/${c.t.id}/rows/${rowId}`, { method: "PATCH", body: { cells: { [c.done]: true } } });
    expect((await tick(c.kid1.client, c.dishes.id)).status).toBe(200);
    expect((await tick(c.kid1.client, c.bins.id)).status).toBe(404);
    expect((await tick(c.kid1.client, c.lawn.id)).status).toBe(404);
    const rows = must(getTracker(sage, c.t.id)).value.rows;
    expect(rows.map((r) => [r.cells[c.chore], r.cells[c.done] ?? false])).toEqual([["Dishes", true], ["Bins", false], ["Lawn", false]]);
    expect(updateRow(c.kid1.person, c.t.id, c.bins.id, { Done: true }).ok).toBe(false);
  });
});

describe("a tracker with no person column, and a guest", () => {
  test("with no person column a child still sees and ticks every row", async () => {
    const kid = await member("child", "Pippa");
    const t = must(createTracker(sage, { title: "Reading", columns: [{ name: "Book", kind: "text" }, { name: "Done", kind: "check" }] })).value;
    const a = must(addRow(sage, t.id, { Book: "One" })).value;
    must(addRow(sage, t.id, { Book: "Two" }));
    expect(must(getTracker(kid.person, t.id)).value.rows).toHaveLength(2);
    expect(updateRow(kid.person, t.id, a.id, { Done: true }).ok).toBe(true);
  });

  test("a guest gets the same own-rows filter as a child", async () => {
    const c = await chart();
    const guest = await member("guest", "Marsh");
    expect(must(getTracker(guest.person, c.t.id)).value.rows).toHaveLength(0);
    expect(updateRow(guest.person, c.t.id, c.dishes.id, { Done: true }).ok).toBe(false);
    must(addRow(sage, c.t.id, { Chore: "Greet", Who: "Marsh" }));
    expect(must(getTracker(guest.person, c.t.id)).value.rows.map((r) => r.cells[c.chore])).toEqual(["Greet"]);
  });
});

describe("the assistant ticks a chore by what it says", () => {
  const run = (args: Record<string, unknown>) => runAssistantTool({ actor: sage, args, callId: "c1" });

  test("tracker_tick finds the row by its words, needs no card, and can untick", async () => {
    const c = await chart();
    expect(assistantVerdict({ actor: sage, args: { action: "tracker_tick", title: "chore chart", values: { Chore: "dishes" } }, tainted: false, adult: true, sources: [] })).toEqual({ allow: true });
    const out = await run({ action: "tracker_tick", title: "chore chart", values: { Chore: "dishes" } });
    expect(out.status).toBe("succeeded");
    expect(out.result?.reply?.text).toContain("Dishes");
    const done = (id: string) => must(getTracker(sage, c.t.id)).value.rows.find((r) => r.id === id)?.cells[c.done];
    expect(done(c.dishes.id)).toBe(true);
    expect(done(c.bins.id)).toBeUndefined();
    expect((await run({ action: "tracker_tick", id: c.t.id, values: { Chore: "Dishes" }, done: false })).status).toBe("succeeded");
    expect(done(c.dishes.id)).toBe(false);
  });

  test("done is read strictly: only true or false, the words no or false are refused", async () => {
    const c = await chart();
    for (const done of ["false", "no"]) {
      const out = await run({ action: "tracker_tick", id: c.t.id, values: { Chore: "Dishes" }, done });
      expect(out.status).toBe("failed");
      expect(out.userMessage).toContain("true to tick or false to untick");
    }
    expect(must(getTracker(sage, c.t.id)).value.rows.find((r) => r.id === c.dishes.id)?.cells[c.done]).toBeUndefined();
  });

  test("a tick that matches no row or several rows fails with the reason", async () => {
    const c = await chart();
    must(addRow(sage, c.t.id, { Chore: "Dishes", Who: "Bruno" }));
    const none = await run({ action: "tracker_tick", id: c.t.id, values: { Chore: "Garage" } });
    expect(none.status).toBe("failed");
    expect(none.userMessage).toContain("No row");
    const many = await run({ action: "tracker_tick", id: c.t.id, values: { Chore: "Dishes" } });
    expect(many.status).toBe("failed");
    expect(many.userMessage).toContain("more than one");
    expect((await run({ action: "tracker_tick", id: c.t.id, values: { Chore: "Dishes", Who: "Bruno" } })).status).toBe("succeeded");
  });
});
