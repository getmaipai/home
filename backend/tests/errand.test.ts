// ERRAND-01: one step per tick, it asks before it finishes, it never runs for a minor or on a model that may not work alone.
import { beforeEach, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { people } from "@/db/schema";
import { answerErrand, cancelErrand, createErrand, listErrands, pauseErrand, resumeErrand, runDueErrands, type ErrandDeps } from "@/lib/errands/errand";
import { listPending } from "@/lib/notifications";
import { TestClient } from "./client";
import { resetDb } from "./reset-db";

beforeEach(() => resetDb());

async function sage() {
  const client = new TestClient();
  await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  return { client, person: db.select().from(people).where(eq(people.displayName, "Sage")).get()! };
}

const found = [{ title: "Vacuum A", url: "https://example.com/a", text: "249" }, { title: "Vacuum B", url: "https://example.com/b", text: "289" }];
function deps(over: Partial<ErrandDeps> = {}) {
  const calls = { search: 0, compare: 0 };
  const value: ErrandDeps = {
    allowed: async () => true,
    search: async () => { calls.search++; return found; },
    compare: async () => { calls.compare++; return [{ title: "Vacuum A", url: "https://example.com/a" }, { title: "Made up", url: "https://example.com/invented" }]; },
    ...over,
  };
  return { value, calls };
}

async function start(personId: string) {
  const row = await createErrand(personId, "Find a robot vacuum under 300 and call to ask which.");
  if (typeof row === "string") throw new Error(row);
  return row;
}

test("one step per tick, then a question; a url the search never returned is dropped; an answer finishes with no model call", async () => {
  const { person } = await sage();
  const row = await start(person.id);
  const { value, calls } = deps();
  await runDueErrands(value);
  expect([calls.search, calls.compare]).toEqual([1, 0]);
  await runDueErrands(value);
  await runDueErrands(value);
  await runDueErrands(value);
  expect([calls.search, calls.compare]).toEqual([1, 1]);
  const waiting = listErrands(person.id)[0]!;
  expect(waiting.status).toBe("waiting");
  expect(waiting.choices.map((c) => c.url)).toEqual(["https://example.com/a"]);
  expect(listPending(person).filter((n) => n.typeId === "errand.question").length).toBe(1);
  expect(answerErrand(person.id, row.id, 5)).toBeNull();
  answerErrand(person.id, row.id, 0);
  await runDueErrands(value);
  const done = listErrands(person.id)[0]!;
  expect([done.status, done.link, calls.compare]).toEqual(["done", "https://example.com/a", 1]);
});

test("nothing runs on a model that may not work on its own", async () => {
  const { person } = await sage();
  await start(person.id);
  const { value, calls } = deps({ allowed: async () => false });
  await runDueErrands(value);
  expect(calls.search).toBe(0);
  expect(listErrands(person.id)[0]!.status).toBe("working");
});

test("an owner who is no longer an adult has nothing run", async () => {
  const { person } = await sage();
  await start(person.id);
  db.update(people).set({ role: "teen" }).where(eq(people.id, person.id)).run();
  const { value, calls } = deps();
  await runDueErrands(value);
  expect(calls.search).toBe(0);
});

test("pause holds it, resume continues, cancel ends it", async () => {
  const { person } = await sage();
  const row = await start(person.id);
  const { value, calls } = deps();
  pauseErrand(person.id, row.id);
  await runDueErrands(value);
  expect(calls.search).toBe(0);
  resumeErrand(person.id, row.id);
  await runDueErrands(value);
  expect(calls.search).toBe(1);
  cancelErrand(person.id, row.id);
  await runDueErrands(value);
  expect([listErrands(person.id)[0]!.status, calls.compare]).toEqual(["stopped", 0]);
});

test("a pause made while a step is running is kept", async () => {
  const { person } = await sage();
  const row = await start(person.id);
  const { value } = deps({ search: async () => { pauseErrand(person.id, row.id); return found; } });
  await runDueErrands(value);
  expect(listErrands(person.id)[0]!.status).toBe("paused");
});

test("past the deadline it stops and says so once", async () => {
  const { person } = await sage();
  await start(person.id);
  const { value, calls } = deps();
  const later = new Date(Date.now() + 8 * 86_400_000);
  await runDueErrands(value, later);
  await runDueErrands(value, later);
  expect([listErrands(person.id)[0]!.status, calls.search]).toEqual(["stopped", 0]);
  expect(listPending(person).filter((n) => n.typeId === "errand.stopped").length).toBe(1);
});

test("only the owner's own errands are reachable over the API", async () => {
  const { client } = await sage();
  const made = await client.post("/api/errands", { goal: "Find a kettle" });
  expect(made.status).toBe(201);
  const list = await client.get("/api/errands");
  expect(((await list.json()) as unknown[]).length).toBe(1);
  expect((await client.post("/api/errands/errand-zzzzzz/cancel", {})).status).toBe(404);
});
