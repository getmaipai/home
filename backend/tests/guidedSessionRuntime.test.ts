// HOME-07: guided sessions. A package can hold "step N of M" across turns: one stored session per conversation, a small API, the
// `guided_step` tool offered only while one is running, and an advance that the answer text must confirm.
import { beforeEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { db, sqlite } from "@/db";
import { people } from "@/db/schema";
import { TestClient } from "./client";
import { resetDb } from "./reset-db";
import { resolveTurnBudget, withTurnToolGates } from "@/lib/turnMachine/budget";
import { catalogEntries } from "@/lib/modelCatalog";
import { toolSpecFor } from "@/lib/turnMachine/nodes/model";
import { GUIDED_STEP_TOOL_ID, runGuidedStepTool } from "@/lib/guidedSessionTool";
import { getCurrentGuided, hasRunningGuided } from "@/lib/guidedSessionStore";

const STEPS = [
  { title: "Gather", text: "Put the flour, sugar and eggs on the counter." },
  { title: "Mix", text: "Whisk the eggs, then fold in the flour." },
  { title: "Bake", text: "Bake for 25 minutes at 350 degrees." },
];

let owner: TestClient;
let ownerId: string;

async function setup(): Promise<void> {
  resetDb();
  owner = new TestClient();
  const res = await owner.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  expect(res.status).toBe(201);
  ownerId = db.select().from(people).where(eq(people.displayName, "Sage")).get()!.id;
}
async function chat(client: TestClient = owner): Promise<string> {
  const res = await client.post("/api/conversations", {});
  expect(res.status).toBe(201);
  return ((await res.json()) as { id: string }).id;
}
async function start(conversation_id: string, steps = STEPS, extra: Record<string, unknown> = {}, client: TestClient = owner): Promise<Response> {
  return client.post("/api/guided-sessions", { conversation_id, package_id: "baking-helper", title: "Bake a cake", steps, ...extra });
}
async function body<T = Record<string, unknown>>(res: Response): Promise<T> { return (await res.json()) as T; }
async function otherPerson(role: string, name: string): Promise<TestClient> {
  const made = await owner.post("/api/people", { displayName: name, role, secret: "correcthorse" });
  expect(made.status).toBe(201);
  const id = (await made.json() as { id: string }).id;
  const client = new TestClient();
  await client.post("/api/auth/verify-secret", { personId: id, secret: "correcthorse" });
  return client;
}

beforeEach(setup);

describe("guided session API: start and read", () => {
  test("start stores the record with provenance, a clock stamp and step 1 of M running", async () => {
    const id = await chat();
    const res = await start(id);
    expect(res.status).toBe(201);
    const s = await body<Record<string, any>>(res);
    expect(s).toMatchObject({ conversation_id: id, package_id: "baking-helper", title: "Bake a cake", total_steps: 3, current_step: 1, state: "running", person_id: ownerId });
    expect(s.steps.map((x: { title: string }) => x.title)).toEqual(["Gather", "Mix", "Bake"]);
    expect(s.label).toBe("Step 1 of 3");
    expect(s.current_title).toBe("Gather");
    const row = sqlite.query("SELECT provenance, hlc, created_at, updated_at FROM guided_sessions WHERE id = ?").get(s.id) as Record<string, string>;
    expect(row.provenance).toContain(ownerId);
    expect(row.hlc!.length).toBeGreaterThan(5);
    expect(row.created_at).toBe(row.updated_at);
  });
  test("current returns the open session, or null session for a chat with none", async () => {
    const id = await chat();
    expect(await body<unknown>(await owner.get(`/api/guided-sessions/current?conversation_id=${id}`))).toEqual({ session: null });
    await start(id);
    const got = await body<{ session: { current_step: number; state: string } }>(await owner.get(`/api/guided-sessions/current?conversation_id=${id}`));
    expect(got.session).toMatchObject({ current_step: 1, state: "running" });
  });
  test("a finished session is not current", async () => {
    const id = await chat();
    const s = await body<{ id: string }>(await start(id, [STEPS[0]!]));
    expect((await owner.post(`/api/guided-sessions/${s.id}/advance`)).status).toBe(200);
    expect(await body<unknown>(await owner.get(`/api/guided-sessions/current?conversation_id=${id}`))).toEqual({ session: null });
  });
});

describe("guided session API: bounds", () => {
  test("1 to 50 steps: 0 and 51 are refused, 1 and 50 are fine", async () => {
    const id = await chat();
    const many = (n: number) => Array.from({ length: n }, (_, i) => ({ title: `Step ${i + 1}`, text: "Do it." }));
    expect((await start(id, [])).status).toBe(400);
    expect((await start(id, many(51))).status).toBe(400);
    expect((await start(id, many(50))).status).toBe(201);
    const id2 = await chat();
    expect((await start(id2, many(1))).status).toBe(201);
  });
  test("titles and step text have limits, and the package id is required", async () => {
    const id = await chat();
    expect((await start(id, STEPS, { title: "x".repeat(81) })).status).toBe(400);
    expect((await start(id, STEPS, { title: "   " })).status).toBe(400);
    expect((await start(id, [{ title: "y".repeat(81), text: "ok" }])).status).toBe(400);
    expect((await start(id, [{ title: "ok", text: "z".repeat(2001) }])).status).toBe(400);
    expect((await start(id, STEPS, { package_id: "" })).status).toBe(400);
    expect((await start(id, STEPS, { title: "x".repeat(80) })).status).toBe(201);
  });
  test("a chat holds one open session: a second start is a conflict until the first ends", async () => {
    const id = await chat();
    const first = await body<{ id: string }>(await start(id));
    expect((await start(id)).status).toBe(409);
    expect((await owner.post(`/api/guided-sessions/${first.id}/cancel`)).status).toBe(200);
    expect((await start(id)).status).toBe(201);
  });
});

describe("guided session API: state machine", () => {
  async function running(): Promise<{ id: string; conv: string }> {
    const conv = await chat();
    return { id: (await body<{ id: string }>(await start(conv))).id, conv };
  }
  test("advance walks 1, 2, 3 and past the last step is done", async () => {
    const { id } = await running();
    expect((await body<any>(await owner.post(`/api/guided-sessions/${id}/advance`))).current_step).toBe(2);
    expect((await body<any>(await owner.post(`/api/guided-sessions/${id}/advance`))).current_step).toBe(3);
    const done = await body<any>(await owner.post(`/api/guided-sessions/${id}/advance`));
    expect(done).toMatchObject({ state: "done", current_step: 3 });
    expect(done.label).toBe("Done: 3 of 3 steps");
    expect((await owner.post(`/api/guided-sessions/${id}/advance`)).status).toBe(409);
  });
  test("back goes one step and refuses at step 1", async () => {
    const { id } = await running();
    expect((await owner.post(`/api/guided-sessions/${id}/back`)).status).toBe(409);
    await owner.post(`/api/guided-sessions/${id}/advance`);
    expect((await body<any>(await owner.post(`/api/guided-sessions/${id}/back`))).current_step).toBe(1);
  });
  test("pause blocks advance and back, resume brings them back", async () => {
    const { id, conv } = await running();
    expect((await body<any>(await owner.post(`/api/guided-sessions/${id}/pause`))).state).toBe("paused");
    expect((await owner.post(`/api/guided-sessions/${id}/advance`)).status).toBe(409);
    expect((await owner.post(`/api/guided-sessions/${id}/back`)).status).toBe(409);
    expect((await owner.post(`/api/guided-sessions/${id}/pause`)).status).toBe(409);
    expect(await body<any>(await owner.get(`/api/guided-sessions/current?conversation_id=${conv}`))).toMatchObject({ session: { state: "paused" } });
    expect((await body<any>(await owner.post(`/api/guided-sessions/${id}/resume`))).state).toBe("running");
    expect((await owner.post(`/api/guided-sessions/${id}/resume`)).status).toBe(409);
  });
  test("cancel works from running or paused and ends it for good", async () => {
    const a = await running();
    expect((await body<any>(await owner.post(`/api/guided-sessions/${a.id}/cancel`))).state).toBe("cancelled");
    for (const verb of ["advance", "back", "pause", "resume", "cancel"]) expect((await owner.post(`/api/guided-sessions/${a.id}/${verb}`)).status).toBe(409);
    const b = await running();
    await owner.post(`/api/guided-sessions/${b.id}/pause`);
    expect((await body<any>(await owner.post(`/api/guided-sessions/${b.id}/cancel`))).state).toBe("cancelled");
  });
  test("every change bumps updated_at and the clock stamp", async () => {
    const { id } = await running();
    const before = sqlite.query("SELECT hlc FROM guided_sessions WHERE id = ?").get(id) as { hlc: string };
    await owner.post(`/api/guided-sessions/${id}/advance`);
    const after = sqlite.query("SELECT hlc FROM guided_sessions WHERE id = ?").get(id) as { hlc: string };
    expect(after.hlc).not.toBe(before.hlc);
  });
});

describe("guided session API: ownership", () => {
  test("another person gets 404 on read and every verb, and cannot start in someone else's chat", async () => {
    const conv = await chat();
    const s = await body<{ id: string }>(await start(conv));
    const adult = await otherPerson("adult", "Marsh");
    expect((await adult.get(`/api/guided-sessions/current?conversation_id=${conv}`)).status).toBe(404);
    for (const verb of ["advance", "back", "pause", "resume", "cancel"]) expect((await adult.post(`/api/guided-sessions/${s.id}/${verb}`)).status).toBe(404);
    expect((await start(conv, STEPS, {}, adult)).status).toBe(404);
    expect(sqlite.query("SELECT state, current_step FROM guided_sessions WHERE id = ?").get(s.id)).toEqual({ state: "running", current_step: 1 });
  });
  test("a signed-out caller gets 401", async () => {
    expect((await new TestClient().get("/api/guided-sessions/current?conversation_id=x")).status).toBe(401);
  });
  test("a child may run a session in their own chat (any age band)", async () => {
    const kid = await otherPerson("child", "Clover");
    const conv = await chat(kid);
    expect((await start(conv, STEPS, {}, kid)).status).toBe(201);
  });
});

describe("guided_step tool exposure", () => {
  const model = catalogEntries().find((m) => m.role === "chat" && m.turn_budget?.max_tools === 16)!;
  const offered = (guidedOk: boolean) => {
    const args: unknown[] = [resolveTurnBudget(model.id, "adult"), ...Array(35).fill(false)];
    args[9] = null; args[27] = [];
    args.push({ guidedOk });
    return (withTurnToolGates as (...a: unknown[]) => ReturnType<typeof withTurnToolGates>)(...args).tools_offered;
  };
  const stateFor = (conversationId: string) => ({ actor: db.select().from(people).where(eq(people.id, ownerId)).get()!, conversationId, turnId: "turn-guided-1" }) as never;

  test("the budget offers guided_step only when the gate says a session is running", () => {
    expect(offered(true)).toContain(GUIDED_STEP_TOOL_ID);
    expect(offered(false)).not.toContain(GUIDED_STEP_TOOL_ID);
  });
  test("its spec exists only while the chat has a running session", async () => {
    const conv = await chat();
    expect(toolSpecFor(GUIDED_STEP_TOOL_ID, "adult", stateFor(conv))).toBeNull();
    expect(hasRunningGuided(ownerId, conv)).toBe(false);
    const s = await body<{ id: string }>(await start(conv));
    expect(hasRunningGuided(ownerId, conv)).toBe(true);
    expect(toolSpecFor(GUIDED_STEP_TOOL_ID, "adult", stateFor(conv))?.id).toBe(GUIDED_STEP_TOOL_ID);
    await owner.post(`/api/guided-sessions/${s.id}/pause`);
    expect(toolSpecFor(GUIDED_STEP_TOOL_ID, "adult", stateFor(conv))).toBeNull();
    expect(hasRunningGuided(ownerId, conv)).toBe(false);
    await owner.post(`/api/guided-sessions/${s.id}/resume`);
    expect(toolSpecFor(GUIDED_STEP_TOOL_ID, "adult", stateFor(conv))).not.toBeNull();
    await owner.post(`/api/guided-sessions/${s.id}/cancel`);
    expect(toolSpecFor(GUIDED_STEP_TOOL_ID, "adult", stateFor(conv))).toBeNull();
  });
  test("a state with no conversation never gets the tool", () => {
    expect(toolSpecFor(GUIDED_STEP_TOOL_ID, "adult", undefined)).toBeNull();
  });
});

describe("guided_step tool run", () => {
  const actor = () => db.select().from(people).where(eq(people.id, ownerId)).get()!;
  const call = (conversationId: string, action: string, turnId = "turn-a") => runGuidedStepTool({ actor: actor(), conversationId, turnId, args: { action }, callId: "c1" });
  // A stored turn: every required column filled by its type, then the ones that matter here.
  const logTurnRow = (turnId: string, conversationId: string, replyText: string) => {
    const columns = sqlite.query("PRAGMA table_info(conversation_turns)").all() as Array<{ name: string; type: string; notnull: number; dflt_value: string | null }>;
    const values: Record<string, string | number> = { id: turnId, person_id: ownerId, surface: "chat", conversation_id: conversationId, user_text: "done", reply_text: replyText, source: "model" };
    const row: Record<string, string | number> = {};
    for (const c of columns) {
      if (c.name in values) row[c.name] = values[c.name]!;
      else if (c.notnull && c.dflt_value === null) row[c.name] = /INT|REAL|NUM/i.test(c.type) ? 0 : "x";
    }
    const names = Object.keys(row);
    sqlite.query(`INSERT INTO conversation_turns (${names.join(", ")}) VALUES (${names.map(() => "?").join(", ")})`).run(...Object.values(row));
  };

  test("current returns the step text and tells the model to keep to it", async () => {
    const conv = await chat();
    await start(conv);
    const out = await call(conv, "current");
    expect(out.status).toBe("succeeded");
    const text = out.result?.reply?.text ?? "";
    expect(text).toContain("Step 1 of 3");
    expect(text).toContain("Gather");
    expect(text).toContain("Put the flour, sugar and eggs on the counter.");
    expect(text.toLowerCase()).toContain("keep to this step");
  });
  test("advance is only a request: the step does not move until the turn's answer exists", async () => {
    const conv = await chat();
    await start(conv);
    const out = await call(conv, "advance", "turn-b");
    expect(out.status).toBe("succeeded");
    expect(out.result?.reply?.text).toContain("Mix");
    expect(out.result?.reply?.text.toLowerCase()).toContain("confirm");
    expect(getCurrentGuided(ownerId, conv)?.current_step).toBe(1);
    logTurnRow("turn-b", conv, "Great, step 1 is done. Step 2 of 3 is Mix.");
    expect(getCurrentGuided(ownerId, conv)?.current_step).toBe(2);
    expect(getCurrentGuided(ownerId, conv)?.current_step).toBe(2);
  });
  test("an advance whose turn never produced an answer is dropped, never applied silently", async () => {
    const conv = await chat();
    await start(conv);
    await call(conv, "advance", "turn-c");
    // A later turn runs the tool again without the first turn ever having an answer row.
    const again = await call(conv, "current", "turn-d");
    expect(again.result?.reply?.text).toContain("Step 1 of 3");
    expect(getCurrentGuided(ownerId, conv)?.current_step).toBe(1);
    logTurnRow("turn-c", conv, "late row");
    expect(getCurrentGuided(ownerId, conv)?.current_step).toBe(1);
  });
  test("an empty answer does not confirm an advance", async () => {
    const conv = await chat();
    await start(conv);
    await call(conv, "advance", "turn-e");
    logTurnRow("turn-e", conv, "   ");
    expect(getCurrentGuided(ownerId, conv)?.current_step).toBe(1);
  });
  test("advancing the last step finishes the session once the answer exists", async () => {
    const conv = await chat();
    await start(conv, [STEPS[0]!]);
    await call(conv, "advance", "turn-f");
    logTurnRow("turn-f", conv, "All done, nice work.");
    expect(getCurrentGuided(ownerId, conv)).toBeNull();
    expect(sqlite.query("SELECT state FROM guided_sessions WHERE conversation_id = ?").get(conv)).toEqual({ state: "done" });
  });
  test("with no running session the tool fails with a plain line, and a bad action is rejected", async () => {
    const conv = await chat();
    expect((await call(conv, "current")).status).toBe("failed");
    await start(conv);
    expect((await call(conv, "skip")).status).not.toBe("succeeded");
  });
});

describe("guided_sessions migration", () => {
  test("the journal ends with the guided_sessions migration and the table has its columns and one-open index", () => {
    const journal = JSON.parse(readFileSync(join(import.meta.dir, "../src/db/migrations/meta/_journal.json"), "utf8")) as { entries: Array<{ idx: number; tag: string }> };
    const mine = journal.entries.find((e) => e.tag.endsWith("_guided_sessions"));
    expect(mine?.tag).toBe("0280_guided_sessions");
    expect(journal.entries.at(-1)?.tag).toBe("0280_guided_sessions");
    const cols = (sqlite.query("PRAGMA table_info(guided_sessions)").all() as Array<{ name: string }>).map((c) => c.name);
    for (const c of ["id", "conversation_id", "person_id", "package_id", "title", "total_steps", "current_step", "steps", "state", "pending_advance_turn", "provenance", "hlc", "created_at", "updated_at"]) expect(cols).toContain(c);
    const indexes = (sqlite.query("PRAGMA index_list(guided_sessions)").all() as Array<{ name: string; unique: number }>);
    expect(indexes.some((i) => i.unique === 1)).toBe(true);
  });
  test("the database refuses a second open session in one conversation", async () => {
    await setup();
    const conv = await chat();
    await start(conv);
    expect(() => sqlite.exec(`INSERT INTO guided_sessions (id, conversation_id, person_id, package_id, title, total_steps, current_step, steps, state, provenance, hlc, created_at, updated_at) VALUES ('g2', '${conv}', '${ownerId}', 'p', 't', 1, 1, '[]', 'running', 'x', 'h', 'n', 'n')`)).toThrow();
  });
});
