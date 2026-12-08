// SCHEDULED-JOBS-01 part B: the signed-in adult's own scheduled and standing jobs over HTTP. Own rows only; the owner
// and admins also get a COUNT of other people's jobs, never an id, title or name (rule 6a). A child or teen is refused.
import { beforeEach, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { people } from "@/db/schema";
import { resetDb } from "./reset-db";
import { TestClient } from "./client";
import { __resetJobSourcesForTests, registerJobSource } from "@/lib/accounts/scheduledJobsRegistry";
import type { JobSource, SourceRow } from "@/lib/accounts/scheduledJobsPanel";

let client: TestClient;
let sageId: string;
const state: Array<SourceRow & { owner: string }> = [];

function fakeSource(): JobSource {
  return {
    kind: "brief",
    list: (personId) => state.filter((r) => r.owner === personId).map(({ owner: _o, ...r }) => r),
    setPaused: (personId, id, paused) => { const r = state.find((x) => x.id === id && x.owner === personId); if (!r) return false; r.paused = paused; return true; },
    remove: (personId, id) => { const i = state.findIndex((x) => x.id === id && x.owner === personId); if (i < 0) return false; state.splice(i, 1); return true; },
    owners: () => [...new Set(state.map((r) => r.owner))],
  };
}

beforeEach(async () => {
  resetDb();
  __resetJobSourcesForTests();
  state.length = 0;
  client = new TestClient();
  await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  sageId = db.select().from(people).where(eq(people.displayName, "Sage")).get()!.id;
  state.push(
    { id: "job-1", kind: "brief", title: "Morning note", nextRun: "2026-12-08T07:00:00Z", lastResult: "ok", paused: false, owner: sageId },
    { id: "job-2", kind: "brief", title: "Someone else's note", nextRun: null, lastResult: "never", paused: false, owner: "per_other" },
  );
  registerJobSource(fakeSource());
});

test("signed out is refused", async () => {
  expect((await new TestClient().get("/api/scheduled-jobs")).status).toBe(401);
});

test("the list holds only my jobs, plus a count of other people's for the owner", async () => {
  const res = await client.get("/api/scheduled-jobs");
  expect(res.status).toBe(200);
  const body = await res.json() as { jobs: Array<{ id: string; title: string }>; others: number | null };
  expect(body.jobs.map((j) => j.id)).toEqual(["job-1"]);
  expect(body.others).toBe(1);
  expect(JSON.stringify(body)).not.toContain("Someone else");
});

test("an empty registry gives an empty list", async () => {
  __resetJobSourcesForTests();
  const body = await (await client.get("/api/scheduled-jobs")).json() as { jobs: unknown[]; others: number | null };
  expect(body).toEqual({ jobs: [], others: 0 });
});

test("pause, resume and delete work on my job; another person's job is not found", async () => {
  expect((await client.post("/api/scheduled-jobs/job-1/pause", { paused: true })).status).toBe(200);
  expect(state.find((r) => r.id === "job-1")!.paused).toBe(true);
  expect((await client.post("/api/scheduled-jobs/job-1/pause", { paused: false })).status).toBe(200);
  expect((await client.post("/api/scheduled-jobs/job-2/pause", { paused: true })).status).toBe(404);
  expect((await client.delete("/api/scheduled-jobs/job-2")).status).toBe(404);
  expect((await client.delete("/api/scheduled-jobs/job-1")).status).toBe(200);
  expect((await client.delete("/api/scheduled-jobs/job-1")).status).toBe(404);
});

async function member(role: string, name: string) {
  const res = await client.post("/api/people", { displayName: name, role, ...(role === "adult" ? { secret: "0000" } : {}) });
  const { id } = await res.json() as { id: string };
  const c = new TestClient();
  if (role === "adult") await c.post("/api/auth/verify-secret", { personId: id, secret: "0000" });
  else await c.post("/api/auth/select", { personId: id });
  return { id, c };
}

test("a child and a teen are refused", async () => {
  for (const [role, name] of [["child", "Nova"], ["teen", "Marlow"]] as const) {
    const { c } = await member(role, name);
    expect((await c.get("/api/scheduled-jobs")).status).toBe(403);
    expect((await c.post("/api/scheduled-jobs/job-1/pause", { paused: true })).status).toBe(403);
    expect((await c.delete("/api/scheduled-jobs/job-1")).status).toBe(403);
  }
});

test("an adult sees only their own jobs and no count of other people's", async () => {
  const { id, c } = await member("adult", "Willow");
  state.push({ id: "job-3", kind: "mail_trigger", title: "Mail filter", nextRun: null, lastResult: "never", paused: false, owner: id });
  const body = await (await c.get("/api/scheduled-jobs")).json() as { jobs: Array<{ id: string }>; others: number | null };
  expect(body.jobs.map((j) => j.id)).toEqual(["job-3"]);
  expect(body.others).toBeNull();
});
