// Slice 10: an errand that ends in a phone call finishes with a call sheet. The hub never dials; the person does.
import { beforeEach, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { people } from "@/db/schema";
import { answerErrand, createErrand, listErrands, recordCallOutcome, runDueErrands, type ErrandDeps } from "@/lib/errands/errand";
import { TestClient } from "./client";
import { resetDb } from "./reset-db";

beforeEach(() => resetDb());

async function sage() {
  const client = new TestClient();
  await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  return { client, person: db.select().from(people).where(eq(people.displayName, "Sage")).get()! };
}

const found = [{ title: "Rivet Plumbing", url: "https://example.com/rivet", text: "Call 555-0142, open 8-5" }];
const deps = (calls: { sheet: number }, over: Partial<ErrandDeps> = {}): ErrandDeps => ({
  allowed: async () => true,
  search: async () => found,
  compare: async () => [{ title: "Rivet Plumbing", url: "https://example.com/rivet" }],
  callSheet: async () => { calls.sheet++; return { phone: "(555) 555-0142", hours: "Mon to Fri 8 to 5", script: "Hi, my kitchen tap drips. Can you come this week?" }; },
  ...over,
});

async function finish(personId: string, goal: string, over: Partial<ErrandDeps> = {}) {
  const calls = { sheet: 0 };
  const row = await createErrand(personId, goal);
  if (typeof row === "string") throw new Error(row);
  for (let i = 0; i < 4; i++) await runDueErrands(deps(calls, over));
  answerErrand(personId, row.id, 0);
  await runDueErrands(deps(calls, over));
  return { id: row.id, calls, row: listErrands(personId)[0]! };
}

test("a call errand finishes with a cleaned number, hours, script and a tel link; nothing is dialed", async () => {
  const { client, person } = await sage();
  const { row, calls } = await finish(person.id, "Find a plumber and give me what to say when I call them.");
  expect(row.status).toBe("done");
  expect(calls.sheet).toBe(1);
  expect(row.callSheet).toEqual({ phone: "5555550142", hours: "Mon to Fri 8 to 5", script: "Hi, my kitchen tap drips. Can you come this week?", outcome: null });
  const listed = await (await client.get("/api/errands")).json() as { call_sheet: { tel: string } | null }[];
  expect(listed[0]!.call_sheet!.tel).toBe("tel:5555550142");
});

test("an errand that is not a call has no call sheet and no extra model call", async () => {
  const { person } = await sage();
  const calls = { sheet: 0 };
  const row = await createErrand(person.id, "Find a robot vacuum under 300 and ask me which.");
  if (typeof row === "string") throw new Error(row);
  const planned: ErrandDeps = { ...deps(calls), plan: async () => "1. Compare the options\n2. Report", runPlanStep: async () => ({ result: "Vacuum A is the better buy." }) };
  for (let i = 0; i < 6; i++) await runDueErrands(planned);
  const done = listErrands(person.id)[0]!;
  expect(done.status).toBe("done");
  expect(done.callSheet).toBeNull();
  expect(calls.sheet).toBe(0);
});

test("a number that is not a phone number is dropped, and the outcome is saved only on the owner's own errand", async () => {
  const { client, person } = await sage();
  const { id, row } = await finish(person.id, "Find a plumber and call them for me later.", { callSheet: async () => ({ phone: "javascript:alert(1)", hours: "", script: "Hello." }) });
  expect(row.callSheet!.phone).toBeNull();
  expect(recordCallOutcome(person.id, "errand-nope", "x")).toBeNull();
  const res = await client.post(`/api/errands/${id}/outcome`, { outcome: "Booked Thursday 9am" });
  expect(res.status).toBe(200);
  expect(listErrands(person.id)[0]!.callSheet!.outcome).toBe("Booked Thursday 9am");
});
