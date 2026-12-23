// TASK-05 over HTTP: grants ticked at hand-off, viewed and revoked on the task page. Adults only, own tasks only.
import { beforeEach, expect, test } from "bun:test";
import { resetDb } from "./reset-db";
import { TestClient } from "./client";

let client: TestClient;
beforeEach(async () => {
  resetDb();
  client = new TestClient();
  await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
});

type Grants = { grants: { id: string; kind: string; uses_left: number; state: string }[]; uses: unknown[] };
const body = { text: "Check my week.", time: "07:00", days: [1, 2, 3, 4, 5] };

test("signed out is refused", async () => {
  expect((await new TestClient().get("/api/turn-schedules/grant-kinds")).status).toBe(401);
});

test("the list is closed and carries the defaults", async () => {
  const res = await (await client.get("/api/turn-schedules/grant-kinds")).json() as { kinds: { kind: string; label: string }[]; default_uses: number; default_days: number };
  expect(res.kinds.map((item) => item.kind).sort()).toEqual(["add_calendar_event", "house_scene", "send_reply_to_known_contact", "set_reminder"]);
  expect([res.default_uses, res.default_days]).toEqual([5, 7]);
});

test("a task made with no ticks has no grants", async () => {
  const task = await (await client.post("/api/turn-schedules", body)).json() as { id: string };
  const res = await (await client.get(`/api/turn-schedules/${task.id}/grants`)).json() as Grants;
  expect(res.grants).toEqual([]);
});

test("ticked kinds are stored at hand-off, viewed, and revoked", async () => {
  const made = await client.post("/api/turn-schedules", { ...body, grants: [{ kind: "add_calendar_event" }, { kind: "set_reminder", uses: 2, expires_days: 3 }] });
  expect(made.status).toBe(200);
  const task = await made.json() as { id: string };
  const res = await (await client.get(`/api/turn-schedules/${task.id}/grants`)).json() as Grants;
  expect(res.grants.map((row) => [row.kind, row.uses_left, row.state]).sort()).toEqual([["add_calendar_event", 5, "live"], ["set_reminder", 2, "live"]]);
  const first = res.grants[0]!;
  expect((await client.delete(`/api/turn-schedules/${task.id}/grants/${first.id}`)).status).toBe(200);
  const after = await (await client.get(`/api/turn-schedules/${task.id}/grants`)).json() as Grants;
  expect(after.grants.find((row) => row.id === first.id)!.state).toBe("revoked");
  expect((await client.delete(`/api/turn-schedules/${task.id}/grants/${first.id}`)).status).toBe(404);
});

test("a never-alone kind stops the hand-off and saves nothing", async () => {
  for (const kind of ["purchase", "send_money", "delete_list", "change_password", "mail_new_recipient", "act_for_another_person"]) {
    const res = await client.post("/api/turn-schedules", { ...body, grants: [{ kind }] });
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toContain("always needs you");
  }
  expect(((await (await client.get("/api/turn-schedules")).json()) as { tasks: unknown[] }).tasks).toHaveLength(0);
  const unknown = await client.post("/api/turn-schedules", { ...body, grants: [{ kind: "post_to_social" }] });
  expect(unknown.status).toBe(400);
});

test("a grant can be added later to an own task, never a never-alone one", async () => {
  const task = await (await client.post("/api/turn-schedules", body)).json() as { id: string };
  expect((await client.post(`/api/turn-schedules/${task.id}/grants`, { kind: "house_scene" })).status).toBe(200);
  expect((await client.post(`/api/turn-schedules/${task.id}/grants`, { kind: "purchase" })).status).toBe(400);
  expect((await client.post(`/api/turn-schedules/sched-nope/grants`, { kind: "house_scene" })).status).toBe(400);
});
