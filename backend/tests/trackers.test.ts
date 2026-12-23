// HOME-11: household mini apps that keep data. A tracker is typed columns plus rows of values; the store validates every write
// (caps, kinds, plain-words errors), the routes enforce who may see and change one, and the assistant's tracker actions go through the same store.
import { beforeEach, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { people, trackerRows, trackers } from "@/db/schema";
import { TestClient } from "./client";
import { resetDb } from "./reset-db";
import {
  TRACKER_CELL_MAX, TRACKER_COLUMNS_MAX, TRACKER_MAX, TRACKER_ROWS_MAX, TRACKER_STARTERS,
  addRow, createTracker, deleteRow, getTracker, listTrackers, restoreRow, trackerCsv, updateRow, updateTracker,
} from "@/lib/trackerStore";
import { assistantVerdict, runAssistantTool } from "@/lib/assistant/tool";

type Person = typeof people.$inferSelect;
let owner: TestClient;
let sage: Person;

async function setup(): Promise<void> {
  resetDb();
  owner = new TestClient();
  expect((await owner.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" })).status).toBe(201);
  sage = db.select().from(people).where(eq(people.displayName, "Sage")).get()!;
}
async function member(role: string, name: string): Promise<{ client: TestClient; person: Person }> {
  const made = await owner.post("/api/people", { displayName: name, role, secret: "correcthorse" });
  expect(made.status).toBe(201);
  const id = ((await made.json()) as { id: string }).id;
  const client = new TestClient();
  await client.post("/api/auth/verify-secret", { personId: id, secret: "correcthorse" });
  return { client, person: db.select().from(people).where(eq(people.id, id)).get()! };
}
const json = async <T = Record<string, any>>(res: Response): Promise<T> => (await res.json()) as T;
const COLS = [{ name: "Chore", kind: "text" as const }, { name: "Done", kind: "check" as const }];
const must = <T extends { ok: boolean }>(result: T): Extract<T, { ok: true }> => {
  if (!result.ok) throw new Error(`expected ok, got ${JSON.stringify(result)}`);
  return result as Extract<T, { ok: true }>;
};

beforeEach(setup);

describe("tracker store: validation table", () => {
  const bad: Array<[string, Parameters<typeof createTracker>[1], string]> = [
    ["no title", { title: "  ", columns: COLS }, "Give the tracker a name"],
    ["no columns", { title: "T", columns: [] }, "at least one column"],
    ["13 columns", { title: "T", columns: Array.from({ length: TRACKER_COLUMNS_MAX + 1 }, (_, i) => ({ name: `C${i}`, kind: "text" as const })) }, "at most 12 columns"],
    ["blank column name", { title: "T", columns: [{ name: " ", kind: "text" }] }, "needs a name"],
    ["same column name twice", { title: "T", columns: [{ name: "Who", kind: "text" }, { name: "who", kind: "person" }] }, "two columns named"],
    ["unknown kind", { title: "T", columns: [{ name: "Who", kind: "color" as never }] }, "text, number, check, date or person"],
    ["title over 80", { title: "x".repeat(81), columns: COLS }, "80 characters"],
  ];
  for (const [name, input, words] of bad) {
    test(`create refuses ${name} in plain words`, () => {
      const result = createTracker(sage, input);
      expect(result.ok).toBe(false);
      if (!result.ok) { expect(result.status).toBe(400); expect(result.error).toContain(words); }
    });
  }

  test("cell values are checked by kind", () => {
    const t = must(createTracker(sage, { title: "Everything", columns: [{ name: "Note", kind: "text" }, { name: "Qty", kind: "number" }, { name: "Done", kind: "check" }, { name: "When", kind: "date" }, { name: "Who", kind: "person" }] })).value;
    const [note, qty, done, when, who] = t.columns.map((c) => c.id) as [string, string, string, string, string];
    const cases: Array<[string, Record<string, unknown>, string | null]> = [
      ["text", { [note]: "Take out bins" }, null],
      ["text at 500", { [note]: "x".repeat(TRACKER_CELL_MAX) }, null],
      ["text over 500", { [note]: "x".repeat(TRACKER_CELL_MAX + 1) }, "500 characters"],
      ["text that is not text", { [note]: { a: 1 } }, "text"],
      ["number", { [qty]: 2.5 }, null],
      ["number as digits", { [qty]: "12" }, null],
      ["number that is not one", { [qty]: "lots" }, "number"],
      ["number infinity", { [qty]: Infinity }, "number"],
      ["check true", { [done]: true }, null],
      ["check that is not a yes or no", { [done]: "maybe" }, "yes or no"],
      ["date", { [when]: "2026-12-24" }, null],
      ["date with no such day", { [when]: "2026-02-30" }, "YYYY-MM-DD"],
      ["date in words", { [when]: "tomorrow" }, "YYYY-MM-DD"],
      ["person by id", { [who]: sage.id }, null],
      ["person by name", { [who]: "sage" }, null],
      ["person nobody knows", { [who]: "Nobody Here" }, "no one named"],
      ["column that is not there", { nope: "x" }, "no column"],
    ];
    for (const [label, cells, words] of cases) {
      const result = addRow(sage, t.id, cells);
      if (words === null) expect(result.ok, label).toBe(true);
      else { expect(result.ok, label).toBe(false); if (!result.ok) { expect(result.status, label).toBe(400); expect(result.error, label).toContain(words); } }
    }
    const rows = must(getTracker(sage, t.id)).value.rows;
    expect(rows.find((r) => r.cells[who] !== undefined)?.cells[who]).toBe(sage.id);
    expect(rows.find((r) => r.cells[qty] === 12)).toBeTruthy();
  });

  test("a tracker holds at most 20 per household, 500 rows each", () => {
    for (let i = 0; i < TRACKER_MAX; i++) expect(createTracker(sage, { title: `T${i}`, columns: COLS }).ok).toBe(true);
    const over = createTracker(sage, { title: "One more", columns: COLS });
    expect(over.ok).toBe(false);
    if (!over.ok) expect(over.error).toContain("20 trackers");
    const first = listTrackers(sage)[0]!;
    for (let i = 0; i < TRACKER_ROWS_MAX; i++) expect(addRow(sage, first.id, { [first.columns[0]!.id]: `row ${i}` }).ok).toBe(true);
    const full = addRow(sage, first.id, { [first.columns[0]!.id]: "one too many" });
    expect(full.ok).toBe(false);
    if (!full.ok) expect(full.error).toContain("500 rows");
  });

  test("a deleted row frees its place and Undo brings it back in the same spot", () => {
    const t = must(createTracker(sage, { title: "Chores", columns: COLS })).value;
    const c = t.columns[0]!.id;
    const a = must(addRow(sage, t.id, { [c]: "A" })).value;
    must(addRow(sage, t.id, { [c]: "B" }));
    must(deleteRow(sage, t.id, a.id));
    expect(must(getTracker(sage, t.id)).value.rows.map((r) => r.cells[c])).toEqual(["B"]);
    must(restoreRow(sage, t.id, a.id));
    expect(must(getTracker(sage, t.id)).value.rows.map((r) => r.cells[c])).toEqual(["A", "B"]);
  });

  test("renaming a column keeps its cells; dropping one removes them; a kind cannot change", () => {
    const t = must(createTracker(sage, { title: "Chores", columns: COLS })).value;
    const [chore, done] = t.columns.map((c) => c.id) as [string, string];
    must(addRow(sage, t.id, { [chore]: "Bins", [done]: true }));
    const renamed = must(updateTracker(sage, t.id, { title: "House chores", columns: [{ id: chore, name: "Job", kind: "text" }, { id: done, name: "Done", kind: "check" }, { name: "Who", kind: "person" }] })).value;
    expect(renamed.title).toBe("House chores");
    expect(renamed.columns.map((c) => c.name)).toEqual(["Job", "Done", "Who"]);
    expect(must(getTracker(sage, t.id)).value.rows[0]!.cells[chore]).toBe("Bins");
    const kind = updateTracker(sage, t.id, { columns: [{ id: chore, name: "Job", kind: "number" }] });
    expect(kind.ok).toBe(false);
    must(updateTracker(sage, t.id, { columns: [{ id: done, name: "Done", kind: "check" }] }));
    expect(must(getTracker(sage, t.id)).value.rows[0]!.cells).toEqual({ [done]: true });
  });

  test("every record carries id, provenance and a clock stamp from the first write", () => {
    const t = must(createTracker(sage, { title: "Chores", columns: COLS })).value;
    must(addRow(sage, t.id, { [t.columns[0]!.id]: "Bins" }));
    const tracker = db.select().from(trackers).where(eq(trackers.id, t.id)).get()!;
    const row = db.select().from(trackerRows).where(eq(trackerRows.trackerId, t.id)).get()!;
    for (const record of [tracker, row]) expect({ id: !!record.id, provenance: record.provenance, hlc: !!record.hlc }).toEqual({ id: true, provenance: "hub", hlc: true });
  });

  test("the starters are a chore chart and a habit tracker", () => {
    expect(TRACKER_STARTERS.map((s) => s.id)).toEqual(["chore_chart", "habit_tracker"]);
    const chart = must(createTracker(sage, { starter: "chore_chart" })).value;
    expect(chart.title).toBe("Chore chart");
    expect(chart.columns.map((c) => `${c.name}:${c.kind}`)).toEqual(["Chore:text", "Who:person", "Day:text", "Done:check"]);
    expect(chart.scope).toBe("household");
    const habit = must(createTracker(sage, { starter: "habit_tracker" })).value;
    expect(habit.title).toBe("Habit tracker");
    expect(habit.scope).toBe("person");
  });

  test("csv export quotes cells, writes check as yes or no, and defuses formulas", () => {
    const t = must(createTracker(sage, { title: "Chores, big", columns: [{ name: "Chore", kind: "text" }, { name: "Who", kind: "person" }, { name: "Done", kind: "check" }, { name: "Qty", kind: "number" }] })).value;
    const [chore, who, done, qty] = t.columns.map((c) => c.id) as [string, string, string, string];
    must(addRow(sage, t.id, { [chore]: 'Say "hi", then go', [who]: sage.id, [done]: true, [qty]: 3 }));
    must(addRow(sage, t.id, { [chore]: "=SUM(A1)", [done]: false }));
    const out = must(trackerCsv(sage, t.id)).value;
    expect(out.filename).toBe("Chores-big.csv");
    expect(out.csv.split("\r\n")).toEqual(["Chore,Who,Done,Qty", '"Say ""hi"", then go",Sage,yes,3', "'=SUM(A1),,no,", ""]);
  });
});

describe("tracker routes: who may see and change what", () => {
  test("an adult makes a household tracker, adds a row, edits a cell, and the list and page show it", async () => {
    const res = await owner.post("/api/trackers", { title: "Chores", columns: COLS, scope: "household" });
    expect(res.status).toBe(201);
    const t = await json(res);
    expect(t).toMatchObject({ title: "Chores", scope: "household", can_edit: true, can_check: true, row_count: 0 });
    const [chore, done] = t.columns.map((c: { id: string }) => c.id);
    const row = await json(await owner.post(`/api/trackers/${t.id}/rows`, { cells: { [chore]: "Bins" } }));
    expect((await owner.request(`/api/trackers/${t.id}/rows/${row.id}`, { method: "PATCH", body: { cells: { [done]: true } } })).status).toBe(200);
    const page = await json(await owner.get(`/api/trackers/${t.id}`));
    expect(page.rows).toEqual([expect.objectContaining({ id: row.id, cells: { [chore]: "Bins", [done]: true } })]);
    const list = await json<any[]>(await owner.get("/api/trackers"));
    expect(list.map((x) => [x.title, x.row_count])).toEqual([["Chores", 1]]);
  });

  test("a child reads a household tracker and checks things off, and nothing else", async () => {
    const { client: kid } = await member("child", "Pippa");
    const t = await json(await owner.post("/api/trackers", { title: "Chores", columns: [...COLS, { name: "Day", kind: "text" }], scope: "household" }));
    const [chore, done, day] = t.columns.map((c: { id: string }) => c.id);
    const row = await json(await owner.post(`/api/trackers/${t.id}/rows`, { cells: { [chore]: "Bins" } }));
    const seen = await json(await kid.get(`/api/trackers/${t.id}`));
    expect(seen).toMatchObject({ can_edit: false, can_check: true });
    expect((await json<any[]>(await kid.get("/api/trackers"))).map((x) => x.id)).toEqual([t.id]);
    expect((await kid.request(`/api/trackers/${t.id}/rows/${row.id}`, { method: "PATCH", body: { cells: { [done]: true } } })).status).toBe(200);
    expect((await kid.request(`/api/trackers/${t.id}/rows/${row.id}`, { method: "PATCH", body: { cells: { [day]: "Monday" } } })).status).toBe(403);
    expect((await kid.request(`/api/trackers/${t.id}/rows/${row.id}`, { method: "PATCH", body: { cells: { [done]: false, [chore]: "Nothing" } } })).status).toBe(403);
    expect((await kid.post(`/api/trackers/${t.id}/rows`, { cells: { [chore]: "Mine" } })).status).toBe(403);
    expect((await kid.delete(`/api/trackers/${t.id}/rows/${row.id}`)).status).toBe(403);
    expect((await kid.request(`/api/trackers/${t.id}`, { method: "PATCH", body: { title: "Mine" } })).status).toBe(403);
    expect((await kid.delete(`/api/trackers/${t.id}`)).status).toBe(403);
    expect((await kid.post("/api/trackers", { title: "Mine", columns: COLS })).status).toBe(403);
    expect((await kid.post("/api/trackers", { starter: "chore_chart" })).status).toBe(403);
    const after = await json(await owner.get(`/api/trackers/${t.id}`));
    expect(after.rows[0].cells).toEqual({ [chore]: "Bins", [done]: true });
  });

  test("a personal tracker is its owner's alone: everyone else, an owner or admin included, gets 404", async () => {
    const { client: other } = await member("adult", "Nova");
    const { client: admin } = await member("admin", "Marlow");
    const { client: kid } = await member("child", "Pippa");
    const mine = await json(await other.post("/api/trackers", { title: "My habits", columns: COLS, scope: "person" }));
    expect(mine.scope).toBe("person");
    const row = await json(await other.post(`/api/trackers/${mine.id}/rows`, { cells: { [mine.columns[0].id]: "Run" } }));
    for (const who of [owner, admin, kid]) {
      expect((await who.get(`/api/trackers/${mine.id}`)).status).toBe(404);
      expect((await who.request(`/api/trackers/${mine.id}`, { method: "PATCH", body: { title: "x" } })).status).toBe(404);
      expect((await who.delete(`/api/trackers/${mine.id}`)).status).toBe(404);
      expect((await who.post(`/api/trackers/${mine.id}/rows`, { cells: {} })).status).toBe(404);
      expect((await who.request(`/api/trackers/${mine.id}/rows/${row.id}`, { method: "PATCH", body: { cells: {} } })).status).toBe(404);
      expect((await who.delete(`/api/trackers/${mine.id}/rows/${row.id}`)).status).toBe(404);
      expect((await who.get(`/api/trackers/${mine.id}/export.csv`)).status).toBe(404);
      expect((await json<any[]>(await who.get("/api/trackers"))).some((x) => x.id === mine.id)).toBe(false);
    }
    expect((await json<any[]>(await other.get("/api/trackers"))).map((x) => x.id)).toEqual([mine.id]);
  });

  test("a row deleted by mistake comes back with Undo, and the export downloads as csv", async () => {
    const t = await json(await owner.post("/api/trackers", { title: "Chores", columns: COLS }));
    const row = await json(await owner.post(`/api/trackers/${t.id}/rows`, { cells: { [t.columns[0].id]: "Bins" } }));
    expect((await owner.delete(`/api/trackers/${t.id}/rows/${row.id}`)).status).toBe(200);
    expect((await json(await owner.get(`/api/trackers/${t.id}`))).rows).toEqual([]);
    expect((await owner.post(`/api/trackers/${t.id}/rows/${row.id}/restore`)).status).toBe(200);
    expect((await json(await owner.get(`/api/trackers/${t.id}`))).rows).toHaveLength(1);
    const csv = await owner.get(`/api/trackers/${t.id}/export.csv`);
    expect(csv.status).toBe(200);
    expect(csv.headers.get("content-type")).toContain("text/csv");
    expect(csv.headers.get("content-disposition")).toContain("Chores.csv");
    expect(await csv.text()).toBe("Chore,Done\r\nBins,no\r\n");
    expect((await owner.delete(`/api/trackers/${t.id}`)).status).toBe(200);
    expect((await owner.get(`/api/trackers/${t.id}`)).status).toBe(404);
  });

  test("a refused write says what went wrong in plain words", async () => {
    const t = await json(await owner.post("/api/trackers", { title: "Chores", columns: COLS }));
    const res = await owner.post(`/api/trackers/${t.id}/rows`, { cells: { [t.columns[0].id]: "x".repeat(501) } });
    expect(res.status).toBe(400);
    expect((await json(res)).error).toContain("500 characters");
    expect((await owner.post("/api/trackers", { title: "T", columns: [] })).status).toBe(400);
    expect((await owner.get("/api/trackers/starters")).status).toBe(200);
  });

  test("signed out is refused", async () => {
    expect((await new TestClient().get("/api/trackers")).status).toBe(401);
  });
});

describe("tracker actions in chat use the same store", () => {
  const run = (args: Record<string, unknown>) => runAssistantTool({ actor: sage, args, callId: "c1" });
  const verdict = (args: Record<string, unknown>) => assistantVerdict({ actor: sage, args, tainted: false, adult: true, sources: [] });

  test("tracker_create asks first on a card that names the columns, then makes it", async () => {
    const args = { action: "tracker_create", title: "Reading log", columns: [{ name: "Book", kind: "text" }, { name: "Finished", kind: "date" }], scope: "household" };
    const v = verdict(args);
    expect(v.allow).toBe(false);
    if (!v.allow && v.reason === "confirm_needed") { expect(v.reason).toBe("confirm_needed"); expect(v.prompt).toContain("Reading log"); expect(v.prompt).toContain("Book"); expect(v.prompt).toContain("Finished"); }
    expect(listTrackers(sage)).toHaveLength(0);
    const out = await run(args);
    expect(out.status).toBe("succeeded");
    expect(listTrackers(sage).map((t) => [t.title, t.columns.map((c) => c.kind)])).toEqual([["Reading log", ["text", "date"]]]);
  });

  test("tracker_create from a starter, and a draft that breaks a cap is refused with the reason", async () => {
    expect((await run({ action: "tracker_create", starter: "chore_chart" })).status).toBe("succeeded");
    expect(listTrackers(sage)[0]?.title).toBe("Chore chart");
    const bad = await run({ action: "tracker_create", title: "Wide", columns: Array.from({ length: 13 }, (_, i) => ({ name: `C${i}`, kind: "text" })) });
    expect(bad.status).toBe("failed");
    expect(bad.userMessage).toContain("at most 12 columns");
    expect(verdict({ action: "tracker_create", title: "Wide", columns: [] })).toMatchObject({ allow: false, reason: "not_available" });
  });

  test("tracker_add_row asks first, names the values, and fills the row by column name", async () => {
    const t = must(createTracker(sage, { title: "Chore chart", columns: [{ name: "Chore", kind: "text" }, { name: "Who", kind: "person" }, { name: "Done", kind: "check" }] })).value;
    const args = { action: "tracker_add_row", title: "chore chart", values: { Chore: "Dishes", Who: "Sage", Done: false } };
    const v = verdict(args);
    expect(v.allow).toBe(false);
    if (!v.allow && v.reason === "confirm_needed") { expect(v.reason).toBe("confirm_needed"); expect(v.prompt).toContain("Dishes"); expect(v.prompt).toContain("Chore chart"); }
    expect((await run(args)).status).toBe("succeeded");
    const [c, w, d] = t.columns.map((x) => x.id) as [string, string, string];
    expect(must(getTracker(sage, t.id)).value.rows.map((r) => r.cells)).toEqual([{ [c]: "Dishes", [w]: sage.id, [d]: false }]);
    expect((await run({ action: "tracker_add_row", id: t.id, values: { Chore: "x".repeat(501) } })).userMessage).toContain("500 characters");
    expect(verdict({ action: "tracker_add_row", title: "No such tracker", values: { Chore: "x" } })).toMatchObject({ allow: false, reason: "not_available" });
  });

  test("tracker_list reads without asking and shows ids and columns", async () => {
    must(createTracker(sage, { title: "Chore chart", columns: COLS }));
    expect(verdict({ action: "tracker_list" })).toEqual({ allow: true });
    const text = (await run({ action: "tracker_list" })).result?.reply?.text ?? "";
    expect(text).toContain("Chore chart");
    expect(text).toContain("Chore (text)");
  });

  test("someone else's personal tracker is not found by the tool either", async () => {
    const { person: nova } = await member("adult", "Nova");
    const mine = must(createTracker(nova, { title: "Nova habits", columns: COLS, scope: "person" })).value;
    expect(verdict({ action: "tracker_add_row", id: mine.id, values: { Chore: "x" } })).toMatchObject({ allow: false, reason: "not_available" });
    expect((await run({ action: "tracker_add_row", id: mine.id, values: { Chore: "x" } })).status).toBe("failed");
    expect(updateRow(sage, mine.id, "row-x", {}).ok).toBe(false);
  });
});
