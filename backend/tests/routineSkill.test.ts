// HOME-10 + SCHED-02: a routine (a scheduled message) may name one saved skill; its instructions apply when the routine runs, held to the
// same availability check chat uses (skillsAvailableTo).
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { OpenAPIHono } from "@hono/zod-openapi";
import { db } from "@/db";
import { people, scheduledJobs, scheduledTasks, sessions } from "@/db/schema";
import { createGrant, GRANT_KINDS } from "@/lib/taskGrants";
import { dataDir } from "@/lib/paths";
import { __resetRuntimeSkillsForTests, createRuntimeSkill, deleteRuntimeSkill } from "@/lib/runtimeSkills";
import { __setWritingFormatsForTests, routineSkillText } from "@/lib/writingFormats";
import { createTurnSchedule, listTurnSchedules, setTurnScheduleSkill } from "@/lib/schedules/turnSchedules";
import { fireHubTurnTask, HUB_FIRE_JOB } from "@/lib/schedules/executor";
import { turnSchedulesRoutes } from "@/routes/turnSchedules";
import { withEngine } from "./turnMachine/modeHarness";
import { resetDb } from "./reset-db";

const app = new OpenAPIHono();
app.route("/api/turn-schedules", turnSchedulesRoutes);
const OWNER = "person-rtsowner1";
const OTHER = "person-rtsadult1";
const stamp = new Date().toISOString();
const SKILL_TEXT = "ROUTINE_SKILL_TEXT: answer as three short bullets.";
const clean = () => { rmSync(join(dataDir, "runtime-skills"), { recursive: true, force: true }); __resetRuntimeSkillsForTests(); };
const person = (id: string) => db.select().from(people).where(eq(people.id, id)).get()!;

function addPerson(id: string, role: string) {
  db.insert(people).values({ id, displayName: id, role, avatarSeed: id, source: "local", createdAt: stamp, updatedAt: stamp, hlc: "1:0:test" }).run();
  db.insert(sessions).values({ id: `sess-${id}`, personId: id, tokenHash: createHash("sha256").update(`session-${id}`).digest("hex"), expiresAt: new Date(Date.now() + 60_000).toISOString(), createdAt: stamp }).run();
}
const request = (path: string, who: string, method: string, body?: unknown) =>
  app.request(`http://localhost/api/turn-schedules${path}`, { method, headers: { "content-type": "application/json", cookie: `session=session-${who}` }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });

function skillOf(who: string, scope: "personal" | "household" = "personal"): string {
  const made = createRuntimeSkill(person(who), { name: "Morning brief", when_to_use: "When asked for a brief", instructions: SKILL_TEXT, scope, child_allowed: false });
  if (!made.ok) throw new Error(made.error);
  return made.value.id;
}
function schedule(skillId?: string): string {
  const made = createTurnSchedule({ person: { id: OWNER, role: "owner" }, text: "Tell me about today.", time: "08:00", days: [], ...(skillId ? { skillId } : {}) });
  if (!made.ok) throw new Error(made.text);
  return made.task.id;
}
/** Runs the task's queued job through the real turn and returns everything the engine was sent. */
async function fire(taskId: string): Promise<string> {
  const job = db.select().from(scheduledJobs).where(eq(scheduledJobs.job, HUB_FIRE_JOB)).all().find((row) => (JSON.parse(row.inputs) as { taskId: string }).taskId === taskId)!;
  return withEngine(() => "All quiet today.", async (seen) => {
    await fireHubTurnTask(job, { allowsBackground: () => true });
    return seen.map((r) => r.messages.map((m) => String(m.content)).join("\n")).join("\n");
  });
}

beforeEach(() => { resetDb(); db.delete(people).run(); clean(); __setWritingFormatsForTests([]); addPerson(OWNER, "owner"); addPerson(OTHER, "adult"); });
afterEach(() => { __setWritingFormatsForTests(null); clean(); resetDb(); });

describe("a routine names a saved skill", () => {
  test("with a live grant, a household skill (which another admin can rewrite) is not used, directly or by reference", () => {
    const house = createRuntimeSkill(person(OWNER), { name: "House rules", when_to_use: "Always", instructions: "HOUSE_TEXT", scope: "household", child_allowed: false });
    const mine = createRuntimeSkill(person(OWNER), { name: "My brief", when_to_use: "Brief", instructions: "Follow @house-rules", scope: "personal", child_allowed: false });
    if (!house.ok || !mine.ok) throw new Error("setup");
    for (const id of [house.value.id, mine.value.id]) {
      expect(routineSkillText(id, person(OWNER), { ownOnly: true })).toBeNull();
      expect(routineSkillText(id, person(OWNER))).not.toBeNull();
    }
    expect(routineSkillText(skillOf(OWNER), person(OWNER), { ownOnly: true })).toContain("ROUTINE_SKILL_TEXT");
  });

  test("the skill's instructions reach the model when the routine runs, outside the data wrapper", async () => {
    const sent = await fire(schedule(skillOf(OWNER)));
    expect(sent).toContain(SKILL_TEXT);
    expect(sent.replace(/<untrusted_data>[\s\S]*?<\/untrusted_data>/g, "")).toContain(SKILL_TEXT);
  });
  test("a routine with no skill sends none", async () => {
    skillOf(OWNER);
    expect(await fire(schedule())).not.toContain("ROUTINE_SKILL_TEXT");
  });
  test("a skill the person can no longer use is left out and the routine still runs", async () => {
    const id = skillOf(OTHER, "personal");
    const own = skillOf(OWNER);
    const taskId = schedule(own);
    deleteRuntimeSkill(person(OWNER), own);
    const sent = await fire(taskId);
    expect(sent).toContain("Tell me about today.");
    expect(sent).not.toContain("ROUTINE_SKILL_TEXT");
    expect(id).not.toBe(own);
  });
  test("a task with a grant never takes someone else's skill", async () => {
    const shared = skillOf(OWNER, "household");
    addPerson("person-rtsadult2", "adult");
    const made = createTurnSchedule({ person: { id: OTHER, role: "adult" }, text: "Tell me about today.", time: "08:00", days: [], skillId: shared });
    if (!made.ok) throw new Error(made.text);
    expect(createGrant({ person: { id: OTHER, role: "adult" }, taskId: made.task.id, grant: { kind: GRANT_KINDS[0]!.kind } }).ok).toBe(true);
    expect(await fire(made.task.id)).not.toContain("ROUTINE_SKILL_TEXT");
  });
  test("changing the skill drops the old comparison baseline", () => {
    const taskId = schedule();
    db.update(scheduledTasks).set({ lastResultText: "All quiet." }).where(eq(scheduledTasks.id, taskId)).run();
    expect(setTurnScheduleSkill(OWNER, taskId, skillOf(OWNER)).ok).toBe(true);
    expect(db.select().from(scheduledTasks).where(eq(scheduledTasks.id, taskId)).get()!.lastResultText).toBe("");
  });
  test("another adult's personal skill cannot be named, on create or on change", async () => {
    const theirs = skillOf(OTHER);
    expect(createTurnSchedule({ person: { id: OWNER, role: "owner" }, text: "x", time: "08:00", days: [], skillId: theirs }).ok).toBe(false);
    expect((await request("", OWNER, "POST", { text: "x", time: "08:00", days: [], skill_id: theirs })).status).toBe(400);
    const taskId = schedule();
    expect((await request(`/${taskId}/skill`, OWNER, "PUT", { skill_id: theirs })).status).toBe(400);
    expect(listTurnSchedules(OWNER).find((t) => t.id === taskId)!.skill_id).toBeNull();
  });
  test("the route saves, changes and clears the skill", async () => {
    const skillId = skillOf(OWNER);
    const res = await request("", OWNER, "POST", { text: "x", time: "08:00", days: [], skill_id: skillId });
    expect(res.status).toBe(200);
    const { id } = (await res.json()) as { id: string; skill_id: string };
    expect(listTurnSchedules(OWNER)[0]!.skill_id).toBe(skillId);
    expect((await request(`/${id}/skill`, OWNER, "PUT", { skill_id: null })).status).toBe(200);
    expect(listTurnSchedules(OWNER)[0]!.skill_id).toBeNull();
    expect((await request(`/${id}/skill`, OWNER, "PUT", { skill_id: skillId })).status).toBe(200);
    expect(listTurnSchedules(OWNER)[0]!.skill_id).toBe(skillId);
    expect((await request(`/${id}/skill`, OTHER, "PUT", { skill_id: null })).status).toBe(404);
  });
});
