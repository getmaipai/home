import { beforeEach, describe, expect, test } from "bun:test";
import { db } from "@/db";
import { musicJobs, people, pictureJobs } from "@/db/schema";
import { createConversation } from "@/lib/conversationHistory";
import { createProject, saveProject } from "@/lib/projects/store";
import { workStatus } from "@/lib/workStatus";
import { TestClient } from "./client";
import { resetDb } from "./reset-db";

beforeEach(() => resetDb());

async function household() {
  const owner = new TestClient();
  await owner.post("/api/auth/setup", { displayName: "Sage", secret: "correct horse battery staple" });
  await owner.post("/api/people", { displayName: "Nova", role: "child" });
  const all = db.select().from(people).all();
  return { sage: all.find((p) => p.displayName === "Sage")!, nova: all.find((p) => p.displayName === "Nova")! };
}

const now = () => new Date().toISOString();
const picture = (id: string, personId: string, over: Partial<typeof pictureJobs.$inferInsert> = {}) => db.insert(pictureJobs).values({ id, personId, kind: "generate", state: "done", percent: 100, prompt: "A red fox in the snow", request: JSON.stringify({ size: "1024x1024", n: 1, seed: null, loras: [], source_file_id: null, audience: "all-ages" }), files: "[]", createdAt: now(), updatedAt: now(), hlc: "h", ...over }).run();

describe("the job and project work status", () => {
  test("one picture job is one task and one result", async () => {
    const { sage } = await household();
    picture("p1", sage.id);
    const status = workStatus(sage, { kind: "job", id: "picture:p1" })!;
    expect(status.state).toBe("finished");
    expect(status.tasks.map((t) => [t.text, t.state])).toEqual([["A red fox in the snow", "done"]]);
    expect(status.results.map((r) => r.label)).toEqual(["A red fox in the snow"]);
  });

  test("a locked item is absent, and so is another person's", async () => {
    const { sage, nova } = await household();
    db.insert(musicJobs).values({ id: "s1", personId: sage.id, task: "text2music", request: JSON.stringify({ title: "Locked song", description: "x", instrumental: false, seconds: 60 }), state: "done", stage: null, progress: 1, lockedAt: now(), createdAt: now(), updatedAt: now(), hlc: "h" } as never).run();
    picture("p1", sage.id);
    expect(workStatus(nova, { kind: "job", id: "picture:p1" })).toBeNull();
    expect(workStatus(sage, { kind: "job", id: "picture:nothing" })).toBeNull();
  });

  test("a child gets the safe label", async () => {
    const { nova } = await household();
    picture("c1", nova.id, { prompt: "a dragon eating a school" });
    const status = workStatus(nova, { kind: "job", id: "picture:c1" })!;
    expect(status.goal?.text).toBe("A picture");
    expect(JSON.stringify(status)).not.toContain("dragon");
  });

  test("a project's steps are tasks, and a chat lists the jobs and projects it started", async () => {
    const { sage } = await household();
    const chat = createConversation(sage);
    if (!chat.ok) throw new Error(chat.error);
    const conversationId = chat.value.id;
    const project = createProject({
      type: "adhoc", title: "A bedtime book",
      plan: { steps: [{ id: "write", kind: "text", needs: [], params: { role: "chat", promptTemplate: "Write it", inputs: [] } }], ceilings: { maxWallSeconds: 60, maxGeneratorJobs: 1 } },
      provenance: { person: sage.id, conversationId, turnId: "turn-marlow1", companion_id: null, planSource: "package" },
    });
    saveProject({ ...project, state: "running", steps: [{ ...project.steps[0]!, state: "running", startedAt: now() }] });
    picture("p1", sage.id, { conversationId });
    const own = workStatus(sage, { kind: "project", id: project.id })!;
    expect([own.state, own.tasks.map((t) => [t.text, t.state])]).toEqual(["working", [["Writing", "running"]]]);
    const status = workStatus(sage, { kind: "chat", id: conversationId })!;
    expect(status.tasks.map((t) => [t.text, t.state])).toEqual([["A red fox in the snow", "done"], ["A bedtime book", "running"]]);
    expect(status.results.map((r) => r.label)).toEqual(["A red fox in the snow"]);
    expect(status.state).toBe("working");
  });
});
