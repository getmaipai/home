// HOME-06: describing a routine in plain words gives a DRAFT list only. Nothing is saved until the person accepts an entry,
// and accepting goes through the same turn-schedule path as making one by hand.
import { beforeEach, expect, test } from "bun:test";
import { db } from "@/db";
import { scheduledTasks } from "@/db/schema";
import { draftRoutine, parseRoutineDraft, __setRoutineCompleterForTests } from "@/lib/schedules/routineDraft";
import { resetDb } from "./reset-db";
import { TestClient } from "./client";

const entry = (over: Record<string, unknown> = {}) => ({ title: "Pack bag", message: "Pack your bag and check the weather.", days: ["mon", "tue", "wed", "thu", "fri"], time: "07:15", person: "Mia", kind: "reminder", ...over });
const said = (value: unknown) => async () => ({ ok: true as const, text: typeof value === "string" ? value : JSON.stringify(value) });
const adult = { id: "p1", role: "adult" };

let client: TestClient;
beforeEach(async () => {
  resetDb();
  __setRoutineCompleterForTests(null);
  client = new TestClient();
  await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
});

test("validation table: good entry passes, bad ones are dropped with a plain warning", () => {
  const good = parseRoutineDraft({ entries: [entry()] });
  expect(good.ok && good.entries).toEqual([{ title: "Pack bag", message: "Pack your bag and check the weather.", days: ["mon", "tue", "wed", "thu", "fri"], time: "07:15", person: "Mia", kind: "reminder" }]);
  for (const bad of [entry({ time: "7:15" }), entry({ time: "24:00" }), entry({ time: "07:60" }), entry({ days: ["funday"] }), entry({ days: [] }), entry({ title: "" }), entry({ title: "x".repeat(81) }), entry({ kind: "alarm" })]) {
    const result = parseRoutineDraft({ entries: [entry({ title: "Keep me" }), bad] });
    expect(result.ok && result.entries.map((e) => e.title)).toEqual(["Keep me"]);
    expect(result.ok && result.warnings.length).toBe(1);
  }
});

test("validation table: empty or all-bad is not ok, more than 12 keeps the first 12 and says so, null person is allowed, days are de-duplicated", () => {
  expect(parseRoutineDraft({ entries: [] }).ok).toBe(false);
  expect(parseRoutineDraft({ entries: [entry({ time: "nope" })] }).ok).toBe(false);
  expect(parseRoutineDraft("not an object").ok).toBe(false);
  const many = parseRoutineDraft({ entries: Array.from({ length: 15 }, (_, i) => entry({ title: `T${i}` })) });
  expect(many.ok && many.entries).toHaveLength(12);
  expect(many.ok && many.warnings.join(" ")).toContain("12");
  const loose = parseRoutineDraft({ entries: [entry({ person: null, days: ["mon", "mon", "fri"] })] });
  expect(loose.ok && loose.entries[0]).toMatchObject({ days: ["mon", "fri"] });
  expect(loose.ok && loose.entries[0]!.person).toBeUndefined();
});

test("draftRoutine returns entries from the completion and sends the words as quoted data", async () => {
  let seen = "";
  __setRoutineCompleterForTests(async (messages) => { seen = JSON.stringify(messages); return { ok: true, text: JSON.stringify({ entries: [entry()] }) }; });
  const result = await draftRoutine("every school morning at 7:15 remind Mia to pack her bag", adult);
  expect(result.ok && result.entries).toHaveLength(1);
  expect(seen).toContain("every school morning");
});

test("a child, a teen, a guest, empty text and a bad completion each give plain words and no entries", async () => {
  __setRoutineCompleterForTests(said({ entries: [entry()] }));
  for (const role of ["child", "teen", "guest"]) expect(await draftRoutine("every day at 8", { id: "p", role })).toMatchObject({ ok: false, reason: "not_allowed" });
  expect(await draftRoutine("   ", adult)).toMatchObject({ ok: false, reason: "empty" });
  __setRoutineCompleterForTests(said("this is not json"));
  expect(await draftRoutine("every day at 8", adult)).toMatchObject({ ok: false, reason: "unreadable" });
  __setRoutineCompleterForTests(said({ entries: [] }));
  expect(await draftRoutine("every day at 8", adult)).toMatchObject({ ok: false, reason: "unreadable" });
  __setRoutineCompleterForTests(async () => ({ ok: false, unavailable: true }));
  const down = await draftRoutine("every day at 8", adult);
  expect(down).toMatchObject({ ok: false, reason: "unavailable" });
  expect(!down.ok && down.text).toMatch(/try again/i);
  __setRoutineCompleterForTests(async () => { throw new Error("boom"); });
  expect(await draftRoutine("every day at 8", adult)).toMatchObject({ ok: false, reason: "unavailable" });
});

test("route: signed out is refused, drafting writes nothing", async () => {
  expect((await new TestClient().post("/api/routines/draft", { text: "every day at 8" })).status).toBe(401);
  __setRoutineCompleterForTests(said({ entries: [entry()] }));
  const res = await client.post("/api/routines/draft", { text: "every school morning at 7:15 remind Mia to pack her bag" });
  expect(res.status).toBe(200);
  const body = await res.json() as { entries: unknown[]; warnings: string[] };
  expect(body.entries).toHaveLength(1);
  expect(body.warnings).toEqual([]);
  expect(db.select().from(scheduledTasks).all()).toHaveLength(0);
});

test("route: a child cannot draft, empty text is 400, a failed model is 503 and 502 for unreadable, all with nothing created", async () => {
  const made = await client.post("/api/people", { displayName: "Nova", role: "child" });
  const { id } = await made.json() as { id: string };
  const kid = new TestClient();
  await kid.post("/api/auth/select", { personId: id });
  __setRoutineCompleterForTests(said({ entries: [entry()] }));
  expect((await kid.post("/api/routines/draft", { text: "every day at 8" })).status).toBe(403);
  expect((await client.post("/api/routines/draft", { text: "" })).status).toBe(400);
  __setRoutineCompleterForTests(async () => ({ ok: false, unavailable: true }));
  const down = await client.post("/api/routines/draft", { text: "every day at 8" });
  expect(down.status).toBe(503);
  expect(((await down.json()) as { error: string }).error).toMatch(/try again/i);
  __setRoutineCompleterForTests(said("{bad"));
  expect((await client.post("/api/routines/draft", { text: "every day at 8" })).status).toBe(502);
  expect(db.select().from(scheduledTasks).all()).toHaveLength(0);
});

test("accepting an entry goes through the existing turn-schedule endpoint, so its rules apply unchanged", async () => {
  __setRoutineCompleterForTests(said({ entries: [entry()] }));
  const draft = await (await client.post("/api/routines/draft", { text: "x" })).json() as { entries: Array<{ time: string; days: string[]; message: string }> };
  const first = draft.entries[0]!;
  const made = await client.post("/api/turn-schedules", { text: `Remind Mia: ${first.message}`, time: first.time, days: [1, 2, 3, 4, 5] });
  expect(made.status).toBe(200);
  expect(db.select().from(scheduledTasks).all()).toHaveLength(1);
  // the same limits as by hand: a bad time or empty words are still refused
  expect((await client.post("/api/turn-schedules", { text: "x", time: "99:99", days: [1] })).status).toBe(400);
  expect((await client.post("/api/turn-schedules", { text: "  ", time: "08:00", days: [1] })).status).toBe(400);
});
