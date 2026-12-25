// HOME-08: a note, a journal entry or a log line by one sentence in chat ("note that the boiler was serviced", "add to my journal: ...",
// "log: ran 5 km"). One chat action, note_add, writes a dated row into the person's own Notes, Journal or Log tracker (HOME-11's store), after
// a card that says the words back. Adults only; refused on a tainted turn; all or nothing. Entry points driven: the assistant verdict and run,
// then the trackers routes the way the Trackers page reads them.
import { beforeEach, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { people } from "@/db/schema";
import { outcomeText } from "@/lib/turnContext";
import { assistantToolSpec, assistantVerdict, runAssistantTool } from "@/lib/assistant/tool";
import { erasePersonData } from "@/lib/personLifecycle";
import { goalReviews, goals, trackerRows, trackers } from "@/db/schema";
import { createGoal } from "@/lib/goalStore";
import { createTracker, getTracker, updateTracker, TRACKER_MAX } from "@/lib/trackerStore";
import { resetDb } from "./reset-db";
import { TestClient } from "./client";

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
const run = async (args: Record<string, unknown>, actor: Person = sage): Promise<string> => outcomeText(await runAssistantTool({ actor, args, callId: "c1" }));
const verdict = (args: Record<string, unknown>, actor: Person = sage, tainted = false, adult = true) => assistantVerdict({ actor, args, tainted, adult, sources: [] });
const card = (args: Record<string, unknown>, actor: Person = sage): string => {
  const v = verdict(args, actor);
  if (v.allow || v.reason !== "confirm_needed") throw new Error(`expected a card, got ${JSON.stringify(v)}`);
  return v.prompt;
};
type TrackerList = { id: string; title: string; scope: string; row_count: number; columns: { id: string; name: string; kind: string }[] }[];
const trackersOf = async (client: TestClient): Promise<TrackerList> => (await client.get("/api/trackers")).json() as Promise<TrackerList>;
const rowsOf = async (client: TestClient, id: string) => ((await (await client.get(`/api/trackers/${id}`)).json()) as { rows: { cells: Record<string, string> }[] }).rows;

beforeEach(async () => {
  resetDb();
  owner = new TestClient();
  expect((await owner.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" })).status).toBe(201);
  sage = db.select().from(people).where(eq(people.displayName, "Sage")).get()!;
});

describe("the sentence in chat: a card first, then a dated row in the person's own tracker", () => {
  test("the tool offers note_add", () => {
    expect(JSON.stringify(assistantToolSpec())).toContain("note_add");
  });

  test("the card says the kind and the words back, and nothing is stored before the yes", async () => {
    const text = card({ action: "note_add", kind: "note", text: "The boiler was serviced" });
    expect(text).toContain("note");
    expect(text).toContain("The boiler was serviced");
    expect(await trackersOf(owner)).toHaveLength(0);
  });

  test("after the yes the note is a dated row in the person's own Notes tracker, and a second note joins the same one", async () => {
    expect(await run({ action: "note_add", kind: "note", text: "The boiler was serviced" })).toContain("Notes");
    await run({ action: "note_add", kind: "note", text: "Order a new filter" });
    const list = await trackersOf(owner);
    expect(list).toHaveLength(1);
    expect(list[0]!.title).toBe("Notes");
    expect(list[0]!.scope).toBe("person");
    const col = (name: string) => list[0]!.columns.find((c) => c.name === name)!.id;
    const rows = await rowsOf(owner, list[0]!.id);
    expect(rows.map((r) => r.cells[col("Entry")])).toEqual(["The boiler was serviced", "Order a new filter"]);
    expect(rows[0]!.cells[col("Date")]).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  test("a journal entry and a log line each go to their own tracker", async () => {
    await run({ action: "note_add", kind: "journal", text: "A quiet day, we walked by the river" });
    await run({ action: "note_add", kind: "log", text: "ran 5 km" });
    const titles = (await trackersOf(owner)).map((t) => t.title).sort();
    expect(titles).toEqual(["Journal", "Log"]);
  });

  test("the person's notes are theirs alone: another adult does not see them", async () => {
    await run({ action: "note_add", kind: "journal", text: "Private thoughts" });
    const other = await member("adult", "Marlow");
    expect(await trackersOf(other.client)).toHaveLength(0);
  });
});

describe("who and when it is refused, and nothing half-written", () => {
  test("a tainted turn is refused and writes nothing", async () => {
    const v = verdict({ action: "note_add", kind: "note", text: "x" }, sage, true);
    expect(v.allow).toBe(false);
    expect(v.allow === false && v.reason).toBe("not_available");
    expect(await trackersOf(owner)).toHaveLength(0);
  });

  test("a child, a teen and a guest are refused by the verdict and by the store itself", async () => {
    for (const role of ["child", "teen", "guest"]) {
      const who = await member(role, role === "child" ? "Pippa" : role === "teen" ? "Daisy" : "Oliver");
      expect(verdict({ action: "note_add", kind: "note", text: "x" }, who.person, false, false)).toEqual({ allow: false, reason: "not_available" });
      const out = await run({ action: "note_add", kind: "note", text: "x" }, who.person);
      expect(out.toLowerCase()).toContain("not");
      expect(await trackersOf(who.client)).toHaveLength(0);
    }
  });

  test("an empty, unknown-kind or too long sentence gets no card and writes nothing", async () => {
    expect(verdict({ action: "note_add", kind: "note", text: "   " })).toEqual({ allow: false, reason: "not_available" });
    expect(verdict({ action: "note_add", kind: "diary", text: "hello" })).toEqual({ allow: false, reason: "not_available" });
    const long = "x".repeat(501);
    expect(verdict({ action: "note_add", kind: "note", text: long })).toEqual({ allow: false, reason: "not_available" });
    expect((await run({ action: "note_add", kind: "note", text: long })).toLowerCase()).toContain("500");
    expect(await trackersOf(owner)).toHaveLength(0);
  });

  test("when the household is at its tracker limit the note is refused and no stray tracker or row appears", async () => {
    for (let i = 0; i < TRACKER_MAX; i++) createTracker(sage, { title: `T${i}`, columns: [{ name: "A", kind: "text" }], scope: "person" });
    const out = await run({ action: "note_add", kind: "note", text: "one more" });
    expect(out).toContain(String(TRACKER_MAX));
    const list = await trackersOf(owner);
    expect(list).toHaveLength(TRACKER_MAX);
    expect(list.every((t) => t.row_count === 0)).toBe(true);
  });
});

describe("a person who changed their own Notes list, and erasure", () => {
  const startNotes = async () => { await run({ action: "note_add", kind: "note", text: "first" }); return (await trackersOf(owner))[0]!; };

  test("a renamed Entry column still takes the note (the first text column), and a renamed Date column still gets the date", async () => {
    const t = await startNotes();
    const cols = t.columns.map((c) => ({ id: c.id, name: c.name === "Entry" ? "What happened" : c.name === "Date" ? "Day" : c.name, kind: c.kind as "text" | "date" }));
    expect(updateTracker(sage, t.id, { columns: cols }).ok).toBe(true);
    expect(await run({ action: "note_add", kind: "note", text: "second" })).toContain("Notes");
    const rows = getTracker(sage, t.id);
    expect(rows.ok && rows.value.rows.map((r) => r.cells[cols[1]!.id])).toEqual(["first", "second"]);
    expect(rows.ok && rows.value.rows[1]!.cells[cols[0]!.id]).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  test("with no text column left the card is refused and the answer is plain, with nothing written", async () => {
    const t = await startNotes();
    const date = t.columns.find((c) => c.kind === "date")!;
    expect(updateTracker(sage, t.id, { columns: [{ id: date.id, name: date.name, kind: "date" }] }).ok).toBe(true);
    expect(verdict({ action: "note_add", kind: "note", text: "again" })).toEqual({ allow: false, reason: "not_available" });
    const said = await run({ action: "note_add", kind: "note", text: "again" });
    expect(said).toContain("no text column");
    expect(said).not.toContain("undefined");
    const rows = getTracker(sage, t.id);
    expect(rows.ok && rows.value.rows).toHaveLength(1);
  });

  test("erasing the person removes their Notes, Journal and Log trackers and every row, and leaves another person's", async () => {
    const other = await member("adult", "Marlow");
    await run({ action: "note_add", kind: "note", text: "mine" });
    await run({ action: "note_add", kind: "journal", text: "mine too" });
    await run({ action: "note_add", kind: "log", text: "ran 5 km" });
    await run({ action: "note_add", kind: "note", text: "theirs" }, other.person);
    expect(db.select().from(trackerRows).all()).toHaveLength(4);
    erasePersonData(sage.id, []);
    expect(db.select().from(trackers).all().map((t) => t.ownerPersonId)).toEqual([other.person.id]);
    expect(db.select().from(trackerRows).all()).toHaveLength(1);
  });

  test("erasing the person also removes their goals and reviews, so no goal points at a deleted tracker, and leaves another person's", async () => {
    const other = await member("adult", "Marlow");
    const mine = createGoal(sage, { title: "Run a 10k", why: "To feel strong", practice: "Run", practice_time: "07:00" });
    const theirs = createGoal(other.person, { title: "Read more", why: "Slow evenings", practice: "Read" });
    expect(mine.ok && theirs.ok).toBe(true);
    erasePersonData(sage.id, []);
    expect(db.select().from(goals).all().map((g) => g.personId)).toEqual([other.person.id]);
    expect(db.select().from(goalReviews).all().every((r) => r.personId === other.person.id)).toBe(true);
    const left = db.select().from(goals).all()[0]!;
    if (left.practiceTrackerId) expect(db.select().from(trackers).all().some((t) => t.id === left.practiceTrackerId)).toBe(true);
  });
});
