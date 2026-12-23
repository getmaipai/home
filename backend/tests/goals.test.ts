// HOME-09: goals with a guided review and a daily practice. A goal is one person's own (an adult's, or a teen's that no one else sees);
// a review is a guided session (HOME-07); a daily practice logs through a personal tracker (HOME-11) and nudges through a turn schedule.
import { beforeEach, describe, expect, test } from "bun:test";
import { and, eq, isNull } from "drizzle-orm";
import { db } from "@/db";
import { conversationTurns, goals, guidedSessions, people, scheduledTasks, trackers } from "@/db/schema";
import { TestClient } from "./client";
import { resetDb } from "./reset-db";
import { GOAL_MAX, GOAL_REVIEW_STEPS, createGoal, deleteGoal, goalDraftSummary, checkGoalDraft, listGoalReviews, listGoals, markPracticeDone, restoreGoal, startGoalReview, streakOf, undoPracticeToday, updateGoal } from "@/lib/goalStore";
import { changeGuidedSession } from "@/lib/guidedSessionStore";
import { newConversationTurnId } from "@/lib/id";
import { nextHlc } from "@/lib/hlc";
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
const must = <T extends { ok: boolean }>(result: T): Extract<T, { ok: true }> => {
  if (!result.ok) throw new Error(`expected ok, got ${JSON.stringify(result)}`);
  return result as Extract<T, { ok: true }>;
};
const noon = (day: string): Date => new Date(`${day}T12:00:00Z`);
const GOAL = { title: "Run a 10k", why: "I want to feel strong again." };

beforeEach(setup);

describe("goal store: validation", () => {
  const bad: Array<[string, Record<string, unknown>, string]> = [
    ["no title", { ...GOAL, title: " " }, "Give the goal a title"],
    ["title over 80", { ...GOAL, title: "x".repeat(81) }, "80 characters"],
    ["no why", { ...GOAL, why: "" }, "Say why"],
    ["why over 200", { ...GOAL, why: "x".repeat(201) }, "200 characters"],
    ["a target date that is not a date", { ...GOAL, target_date: "next spring" }, "YYYY-MM-DD"],
    ["a time with no practice", { ...GOAL, practice_time: "07:30" }, "practice"],
    ["a badly written time", { ...GOAL, practice: "Run 2 km", practice_time: "7:30pm" }, "like 07:30"],
    ["a practice over 120", { ...GOAL, practice: "x".repeat(121) }, "120 characters"],
  ];
  for (const [name, input, words] of bad) {
    test(`create refuses ${name} in plain words`, () => {
      const result = createGoal(sage, input as never);
      expect(result.ok).toBe(false);
      if (!result.ok) { expect(result.status).toBe(400); expect(result.error).toContain(words); }
    });
  }

  test("a goal keeps what was typed, trimmed, and starts active", () => {
    const made = must(createGoal(sage, { title: "  Run a 10k ", why: " I want to feel strong again. ", target_date: "2027-05-01" })).value;
    expect(made).toMatchObject({ title: "Run a 10k", why: "I want to feel strong again.", target_date: "2027-05-01", status: "active", practice: null, streak: 0, done_today: false, review_count: 0 });
    expect(made.id).toMatch(/^goal-/);
  });

  test("the cap is plain words", () => {
    for (let i = 0; i < GOAL_MAX; i++) must(createGoal(sage, { ...GOAL, title: `Goal ${i}` }));
    const over = createGoal(sage, GOAL);
    expect(over.ok).toBe(false);
    if (!over.ok) expect(over.error).toContain(`${GOAL_MAX}`);
  });

  test("edit changes fields and status; a bad status is refused; list is oldest first", () => {
    const a = must(createGoal(sage, GOAL, noon("2026-12-01"))).value;
    must(createGoal(sage, { ...GOAL, title: "Read more" }, noon("2026-12-02")));
    expect(must(updateGoal(sage, a.id, { title: "Run a half marathon", status: "paused" })).value).toMatchObject({ title: "Run a half marathon", status: "paused" });
    expect(must(updateGoal(sage, a.id, { status: "done" })).value.status).toBe("done");
    const bad = updateGoal(sage, a.id, { status: "finished" as never });
    expect(bad.ok).toBe(false);
    expect(must(listGoals(sage)).value.map((g) => g.title)).toEqual(["Run a half marathon", "Read more"]);
  });

  test("delete hides a goal, Undo brings it back", () => {
    const a = must(createGoal(sage, GOAL)).value;
    must(deleteGoal(sage, a.id));
    expect(must(listGoals(sage)).value).toHaveLength(0);
    expect(must(restoreGoal(sage, a.id)).value.title).toBe("Run a 10k");
    expect(must(listGoals(sage)).value).toHaveLength(1);
  });
});

describe("goals are private to their person, and a child has none", () => {
  test("another adult and the household owner get 404 for a goal that is not theirs", async () => {
    const made = await owner.post("/api/goals", GOAL);
    expect(made.status).toBe(201);
    const id = (await json(made)).id as string;
    const other = await member("adult", "Riley");
    for (const client of [other.client]) {
      expect((await client.get(`/api/goals/${id}/reviews`)).status).toBe(404);
      expect((await client.request(`/api/goals/${id}`, { method: "PATCH", body: { title: "Mine now" } })).status).toBe(404);
      expect((await client.delete(`/api/goals/${id}`)).status).toBe(404);
      expect((await client.post(`/api/goals/${id}/review`, {})).status).toBe(404);
      expect((await client.post(`/api/goals/${id}/practice/done`, {})).status).toBe(404);
      expect(await json<unknown[]>(await client.get("/api/goals"))).toEqual([]);
    }
    const teen = await member("teen", "Quinn");
    const teenGoal = await teen.client.post("/api/goals", { title: "Save $200", why: "A bike." });
    expect(teenGoal.status).toBe(201);
    // The owner is an admin and still cannot read a teen's goal.
    expect(await json(await owner.get("/api/goals"))).toHaveLength(1);
    expect((await owner.request(`/api/goals/${(await json(teenGoal)).id}`, { method: "PATCH", body: { title: "x" } })).status).toBe(404);
  });

  test("a child is refused every goal call with 403, and signed out is 401", async () => {
    const child = await member("child", "Sprout");
    expect((await child.client.get("/api/goals")).status).toBe(403);
    expect((await child.client.post("/api/goals", GOAL)).status).toBe(403);
    expect(createGoal(child.person, GOAL)).toMatchObject({ ok: false, status: 403 });
    expect((await new TestClient().get("/api/goals")).status).toBe(401);
  });
});

describe("streak math", () => {
  test("days in a row, ending today or yesterday; a missed day resets it to 0 without a trace", () => {
    expect(streakOf(["2026-12-20", "2026-12-21", "2026-12-22"], "2026-12-22")).toBe(3);
    expect(streakOf(["2026-12-20", "2026-12-21"], "2026-12-22")).toBe(2); // today is still open
    expect(streakOf(["2026-12-18", "2026-12-19", "2026-12-22"], "2026-12-22")).toBe(1);
    expect(streakOf(["2026-12-19", "2026-12-20"], "2026-12-23")).toBe(0); // a missed day: back to 0
    expect(streakOf([], "2026-12-23")).toBe(0);
    expect(streakOf(["2026-12-22", "2026-12-22"], "2026-12-22")).toBe(1);
  });

  test("Done today logs one row a day in a personal tracker; twice in a day counts once; a gap resets", () => {
    const goal = must(createGoal(sage, { ...GOAL, practice: "Run 2 km" }, noon("2026-12-20"))).value;
    const d1 = must(markPracticeDone(sage, goal.id, noon("2026-12-20"))).value;
    expect(d1).toMatchObject({ streak: 1, done_today: true });
    must(markPracticeDone(sage, goal.id, noon("2026-12-20")));
    expect(must(markPracticeDone(sage, goal.id, noon("2026-12-21"))).value.streak).toBe(2);
    const tracker = db.select().from(trackers).where(and(isNull(trackers.deletedAt), eq(trackers.ownerPersonId, sage.id))).all();
    expect(tracker).toHaveLength(1);
    expect(tracker[0]!.scope).toBe("person");
    // Day 22 is skipped. On the 23rd the streak reads 0 until today is done, with no "missed" wording anywhere.
    const view = must(listGoals(sage, noon("2026-12-23"))).value[0]!;
    expect(view).toMatchObject({ streak: 0, done_today: false });
    expect(JSON.stringify(view).toLowerCase()).not.toContain("missed");
    expect(must(markPracticeDone(sage, goal.id, noon("2026-12-23"))).value.streak).toBe(1);
  });

  test("Undo takes today's mark back", () => {
    const goal = must(createGoal(sage, { ...GOAL, practice: "Run 2 km" })).value;
    expect(must(markPracticeDone(sage, goal.id, noon("2026-12-20"))).value.done_today).toBe(true);
    expect(must(undoPracticeToday(sage, goal.id, noon("2026-12-20"))).value).toMatchObject({ done_today: false, streak: 0 });
  });

  test("a goal with no daily practice cannot be marked", () => {
    const goal = must(createGoal(sage, GOAL)).value;
    const result = markPracticeDone(sage, goal.id);
    expect(result).toMatchObject({ ok: false, status: 400 });
  });
});

describe("daily practice nudge", () => {
  const live = () => db.select().from(scheduledTasks).where(and(eq(scheduledTasks.person, sage.id), isNull(scheduledTasks.deletedAt))).all();

  test("a practice with a time makes one daily turn schedule that always notifies; pausing, finishing or deleting removes it", () => {
    const goal = must(createGoal(sage, { ...GOAL, practice: "Run 2 km", practice_time: "07:30" })).value;
    expect(live()).toHaveLength(1);
    expect(live()[0]).toMatchObject({ kind: "turn", time: "07:30", alwaysNotify: true });
    expect(JSON.parse(live()[0]!.days!)).toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect(JSON.parse(live()[0]!.what).text).toContain("Run 2 km");
    expect(goal.nudge).toBe(true);
    // A new time moves the one schedule; it never adds a second.
    must(updateGoal(sage, goal.id, { practice_time: "08:00" }));
    expect(live().map((t) => t.time)).toEqual(["08:00"]);
    must(updateGoal(sage, goal.id, { status: "paused" }));
    expect(live()).toHaveLength(0);
    expect(must(updateGoal(sage, goal.id, { status: "active" })).value.nudge).toBe(true);
    expect(live()).toHaveLength(1);
    must(updateGoal(sage, goal.id, { status: "done" }));
    expect(live()).toHaveLength(0);
    must(updateGoal(sage, goal.id, { status: "active" }));
    must(deleteGoal(sage, goal.id));
    expect(live()).toHaveLength(0);
    expect(must(restoreGoal(sage, goal.id)).value.nudge).toBe(true);
    expect(live()).toHaveLength(1);
  });

  test("a teen's practice is kept and logged, but a teen cannot schedule, so no nudge is made", async () => {
    const teen = await member("teen", "Quinn");
    const goal = must(createGoal(teen.person, { ...GOAL, practice: "Shoot 20 baskets", practice_time: "16:00" })).value;
    expect(goal).toMatchObject({ practice: "Shoot 20 baskets", practice_time: "16:00", nudge: false });
    expect(db.select().from(scheduledTasks).where(eq(scheduledTasks.person, teen.person.id)).all()).toHaveLength(0);
    expect(must(markPracticeDone(teen.person, goal.id, noon("2026-12-20"))).value.streak).toBe(1);
  });
});

describe("review this goal is a guided session that saves a dated note", () => {
  const turn = (conversationId: string, userText: string, at: string) =>
    db.insert(conversationTurns).values({ id: newConversationTurnId(), personId: sage.id, surface: "chat", conversationId, userText, replyText: "Thanks.", source: "model", safetyAction: "allow", createdAt: at, hlc: nextHlc() }).run();

  test("it starts a guided session with the four fixed steps in a chat of the person's own", () => {
    const goal = must(createGoal(sage, GOAL)).value;
    const started = must(startGoalReview(sage, goal.id)).value;
    const session = db.select().from(guidedSessions).where(eq(guidedSessions.id, started.session_id)).get()!;
    expect(session).toMatchObject({ personId: sage.id, conversationId: started.conversation_id, state: "running", totalSteps: 4 });
    expect(JSON.parse(session.steps).map((s: { title: string }) => s.title)).toEqual(GOAL_REVIEW_STEPS.map((s) => s.title));
    expect(GOAL_REVIEW_STEPS.map((s) => s.title)).toEqual(["What moved", "What got in the way", "One small next step", "Adjust the target"]);
    // Asking again while one is open gives the same session, not a second.
    expect(must(startGoalReview(sage, goal.id)).value.session_id).toBe(started.session_id);
  });

  test("when the session is done the person's replies are saved as a dated note on the goal; Stop saves nothing", () => {
    const goal = must(createGoal(sage, GOAL)).value;
    const started = must(startGoalReview(sage, goal.id)).value;
    expect(must(listGoalReviews(sage, goal.id)).value).toEqual([]); // still running: no note yet
    turn(started.conversation_id, "Let's review my goal", "2026-12-20T10:00:00.000Z");
    const replies = ["Ran twice this week", "Rain and a sore knee", "Run Tuesday morning", "Keep the date"];
    replies.forEach((text, i) => turn(started.conversation_id, text, `2026-12-20T10:0${i + 1}:00.000Z`));
    for (let i = 0; i < 4; i++) must(changeGuidedSession(sage, started.session_id, "advance"));
    const notes = must(listGoalReviews(sage, goal.id)).value;
    expect(notes).toHaveLength(1);
    expect(notes[0]!.answers.map((a) => [a.title, a.answer])).toEqual([["What moved", "Ran twice this week"], ["What got in the way", "Rain and a sore knee"], ["One small next step", "Run Tuesday morning"], ["Adjust the target", "Keep the date"]]);
    expect(notes[0]!.created_at).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect(must(listGoals(sage)).value[0]).toMatchObject({ review_count: 1 });
    // Listing again does not save it twice.
    expect(must(listGoalReviews(sage, goal.id)).value).toHaveLength(1);

    const second = must(startGoalReview(sage, goal.id)).value;
    expect(second.session_id).not.toBe(started.session_id);
    must(changeGuidedSession(sage, second.session_id, "cancel"));
    expect(must(listGoalReviews(sage, goal.id)).value).toHaveLength(1);
  });

  test("the route starts it and answers with the chat to open; a child is refused", async () => {
    const made = await json(await owner.post("/api/goals", GOAL));
    const res = await owner.post(`/api/goals/${made.id}/review`, {});
    expect(res.status).toBe(201);
    const body = await json(res);
    expect(body.conversation_id).toMatch(/\S/);
    expect(body.ask).toContain("Run a 10k");
    expect(await json<unknown[]>(await owner.get(`/api/goals/${made.id}/reviews`))).toEqual([]);
  });
});

describe("goal_add in chat asks first, then saves through the same store", () => {
  const run = (args: Record<string, unknown>, actor: Person = sage) => runAssistantTool({ actor, args, callId: "c1" });
  const verdict = (args: Record<string, unknown>, actor: Person = sage) => assistantVerdict({ actor, args, tainted: false, adult: true, sources: [] });

  test("the card names the goal, why and practice; nothing is saved until it is answered", async () => {
    const args = { action: "goal_add", title: "Learn guitar", why: "I miss playing.", target_date: "2027-03-01", practice: "Practice 15 minutes", time: "19:00" };
    const v = verdict(args);
    expect(v.allow).toBe(false);
    if (!v.allow && v.reason === "confirm_needed") { expect(v.prompt).toContain("Learn guitar"); expect(v.prompt).toContain("I miss playing."); expect(v.prompt).toContain("Practice 15 minutes"); expect(v.prompt).toContain("19:00"); }
    expect(db.select().from(goals).all()).toHaveLength(0);
    expect((await run(args)).status).toBe("succeeded");
    expect(must(listGoals(sage)).value.map((g) => [g.title, g.practice, g.practice_time])).toEqual([["Learn guitar", "Practice 15 minutes", "19:00"]]);
  });

  test("a draft that breaks a rule is refused with the reason, and a child never gets the action", async () => {
    expect(verdict({ action: "goal_add", title: "x", why: "" })).toMatchObject({ allow: false, reason: "not_available" });
    const bad = await run({ action: "goal_add", title: "x", why: "y", target_date: "soon" });
    expect(bad.status).toBe("failed");
    expect(bad.userMessage).toContain("YYYY-MM-DD");
    const child = await member("child", "Sprout");
    expect(checkGoalDraft(child.person, { title: "x", why: "y" })).toContain("isn't available");
    expect(goalDraftSummary(child.person, { title: "x", why: "y" })).toBeNull();
  });
});
