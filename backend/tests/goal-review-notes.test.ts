// The goal review shows a person the Notes, Journal and Log rows they wrote since the last review, as a plain list. Adults only, the
// person's own rows only, never read by a model. Entry point: GET /api/goals/:id/review-notes through the real app.
import { beforeEach, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { goalReviews, people, trackerRows } from "@/db/schema";
import { createGoal } from "@/lib/goalStore";
import { addNote } from "@/lib/noteStore";
import { createTracker, addRow } from "@/lib/trackerStore";
import { resetDb } from "./reset-db";
import { TestClient } from "./client";

type Person = typeof people.$inferSelect;
type Note = { id: string; kind: string; date: string; text: string };
type Reply = { since: string; notes: Note[] };
let owner: TestClient;
let sage: Person;
const GOAL = { title: "Run a 10k", why: "I want to feel strong again." };

async function member(role: string, name: string): Promise<{ client: TestClient; person: Person }> {
  const made = await owner.post("/api/people", { displayName: name, role, secret: "correcthorse" });
  expect(made.status).toBe(201);
  const id = ((await made.json()) as { id: string }).id;
  const client = new TestClient();
  await client.post("/api/auth/verify-secret", { personId: id, secret: "correcthorse" });
  return { client, person: db.select().from(people).where(eq(people.id, id)).get()! };
}
const goalOf = (actor: Person): string => { const g = createGoal(actor, GOAL); if (!g.ok) throw new Error(g.error); return g.value.id; };
const note = (actor: Person, kind: string, text: string): void => { const r = addNote(actor, { kind, text }); if (!r.ok) throw new Error(r.error); };
const read = async (client: TestClient, id: string) => client.get(`/api/goals/${id}/review-notes`);

beforeEach(async () => {
  resetDb();
  owner = new TestClient();
  expect((await owner.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" })).status).toBe(201);
  sage = db.select().from(people).where(eq(people.displayName, "Sage")).get()!;
});

describe("goal review notes", () => {
  test("lists the person's own notes, journal and log lines, newest first", async () => {
    const id = goalOf(sage);
    note(sage, "note", "Boiler serviced");
    note(sage, "journal", "Slept well");
    note(sage, "log", "Ran 5 km");
    const res = await read(owner, id);
    expect(res.status).toBe(200);
    const body = (await res.json()) as Reply;
    expect(body.notes.map((n) => n.text)).toEqual(["Ran 5 km", "Slept well", "Boiler serviced"]);
    expect(body.notes.map((n) => n.kind)).toEqual(["log", "journal", "note"]);
  });

  test("rows written in the same millisecond still list newest first", async () => {
    const id = goalOf(sage);
    const texts = Array.from({ length: 12 }, (_, i) => `tied ${i}`);
    texts.forEach((t, i) => note(sage, i % 2 ? "journal" : "log", t));
    db.update(trackerRows).set({ createdAt: new Date().toISOString() }).run();
    const body = (await (await read(owner, id)).json()) as Reply;
    expect(body.notes.map((n) => n.text)).toEqual([...texts].reverse());
  });

  test("never shows another person's rows, even an adult's, even with an id or kind param", async () => {
    const adult = await member("adult", "Marsh");
    const id = goalOf(sage);
    note(adult.person, "journal", "Marsh private line");
    note(sage, "note", "Sage line");
    const body = (await (await read(owner, id)).json()) as Reply;
    expect(JSON.stringify(body)).not.toContain("Marsh private line");
    const sneaky = await owner.get(`/api/goals/${id}/review-notes?person=${adult.person.id}&personId=${adult.person.id}&tracker=any`);
    expect(JSON.stringify(await sneaky.json())).not.toContain("Marsh private line");
    // another adult cannot read through Sage's goal id either
    expect((await read(adult.client, id)).status).toBe(404);
    // a household tracker named Notes is not the person's own list
    const house = createTracker(sage, { title: "Notes", columns: [{ name: "Entry", kind: "text" }], scope: "household" });
    if (!house.ok) throw new Error(house.error);
    addRow(sage, house.value.id, { [house.value.columns[0]!.id]: "Household line" });
    expect(JSON.stringify(await (await read(owner, id)).json())).not.toContain("Household line");
  });

  test("a teen, a child and a guest get 403 and no rows", async () => {
    for (const [role, name] of [["teen", "Riff"], ["child", "Pippa"], ["guest", "Rover"]] as const) {
      const m = await member(role, name);
      const res = await read(m.client, "goal-none");
      expect(res.status).toBe(403);
      expect(JSON.stringify(await res.json())).not.toContain("notes\":[");
    }
  });

  test("the window starts at the last saved review", async () => {
    const id = goalOf(sage);
    note(sage, "note", "Before the review");
    const mark = "2026-12-20T10:00:00.000Z";
    db.update(trackerRows).set({ createdAt: "2026-12-10T10:00:00.000Z" }).run();
    db.insert(goalReviews).values({ id: "gr-1", goalId: id, personId: sage.id, conversationId: "c", sessionId: "s", state: "saved", answers: "[]", provenance: "hub", hlc: "h", createdAt: mark, updatedAt: mark }).run();
    note(sage, "note", "After the review");
    const body = (await (await read(owner, id)).json()) as Reply;
    expect(body.notes.map((n) => n.text)).toEqual(["After the review"]);
    expect(body.since).toBe(mark);
  });

  test("with no review the window is the last 14 days", async () => {
    const id = goalOf(sage);
    note(sage, "note", "Recent");
    note(sage, "note", "Old");
    const old = db.select().from(trackerRows).all().find((r) => r.cells.includes("Old"))!;
    db.update(trackerRows).set({ createdAt: new Date(Date.now() - 20 * 86400000).toISOString() }).where(eq(trackerRows.id, old.id)).run();
    const body = (await (await read(owner, id)).json()) as Reply;
    expect(body.notes.map((n) => n.text)).toEqual(["Recent"]);
  });

  test("at most 50 rows, newest first", async () => {
    const id = goalOf(sage);
    for (let i = 0; i < 55; i++) note(sage, "log", `line ${i}`);
    const body = (await (await read(owner, id)).json()) as Reply;
    expect(body.notes).toHaveLength(50);
    expect(body.notes[0]!.text).toBe("line 54");
  });

  test("empty when there is nothing; a deleted row stays out", async () => {
    const id = goalOf(sage);
    expect(((await (await read(owner, id)).json()) as Reply).notes).toEqual([]);
    note(sage, "note", "Gone");
    db.update(trackerRows).set({ deletedAt: new Date().toISOString() }).run();
    expect(((await (await read(owner, id)).json()) as Reply).notes).toEqual([]);
  });

  test("the route makes no model call: the module imports nothing that reaches one", async () => {
    const src = await Bun.file(new URL("../src/lib/goalReviewNotes.ts", import.meta.url)).text();
    expect(src).not.toMatch(/from "@\/lib\/(turn|llm|model|engine|assistant|chat|guided)/i);
    expect(src).not.toMatch(/fetch\(|complete\(|generate\(/);
  });

  test("a missing goal is 404", async () => {
    expect((await read(owner, "goal-missing")).status).toBe(404);
  });
});
