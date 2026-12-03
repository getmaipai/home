import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { people, videoJobs } from "@/db/schema";
import { resetDb } from "./reset-db";
import { dataDir } from "@/lib/paths";
import { EDIT_RESTART_LINE, getVideoJobFor, startVideoEditJob, __resetVideoJobsForTests, resumeVideoJobs, type VideoJob } from "@/lib/videos/jobs";
import type { PersonRow } from "@/types";
import { __setStackEditTimingForTests } from "@/lib/videos/stackEdit";
import { __setStackClientForTests, __resetStackEngineForTests } from "@/lib/stackEngine";
import type { StackClient } from "@/lib/stack/client";
import { installFakeVideoStack, type FakeVideoStack } from "./videoFixture";
import { until } from "./pictureFixture";
import { resetDb as resetDatabase } from "./reset-db";

let fake: FakeVideoStack;
beforeEach(() => { resetDb(); __resetVideoJobsForTests(); fake = installFakeVideoStack(); });
afterEach(() => { fake.restore(); __resetVideoJobsForTests(); __setStackEditTimingForTests(null); __resetStackEngineForTests(); });

function person(name: string): PersonRow {
  const now = new Date().toISOString();
  const id = `person-${name.toLowerCase()}xyz`;
  db.insert(people).values({ id, displayName: name, role: "owner", avatarSeed: name, source: "local", createdAt: now, updatedAt: now, hlc: "1:0:test" }).run();
  return db.select().from(people).where(eq(people.id, id)).get() as PersonRow;
}
function orphan(actor: PersonRow, id: string) {
  const now = new Date().toISOString();
  db.insert(videoJobs).values({ id, createdAt: now, updatedAt: now, personId: actor.id, conversationId: null, turnId: null, companionId: null, kind: "edit", state: "running", stackJob: null, percent: 5, phase: "editing", position: null, prompt: "a paper boat",
    request: JSON.stringify({ size: "768x448", seconds: 5, seed: 1, loras: [], source_file_id: null, audience: "adult" }), error: null, files: "[]", hlc: "1:0:test" }).run();
}

describe("video boot safety", () => {
  test("a corrupt unfinished row is failed and does not stop the other rows", async () => {
    resetDatabase();
    const actor = person("Sage");
    const now = new Date().toISOString();
    const corruptId = "video-corrupt-request";
    db.insert(videoJobs).values({ id: corruptId, createdAt: now, updatedAt: now, personId: actor.id, conversationId: null, turnId: null, companionId: null, kind: "generate", state: "running", stackJob: "stack-corrupt", percent: 5, phase: "making", position: null, prompt: "a paper boat", request: "{not json", error: null, files: "[]", hlc: "1:0:test" }).run();
    orphan(actor, "video-boot-orphan");
    expect(() => resumeVideoJobs()).not.toThrow();
    await until(() => getVideoJobFor(actor, "video-boot-orphan")?.state === "failed");
    expect(getVideoJobFor(actor, "video-boot-orphan")?.error).toBe(EDIT_RESTART_LINE);
    const corrupt = db.select().from(videoJobs).where(eq(videoJobs.id, corruptId)).get();
    expect(corrupt?.state).toBe("failed");
    expect(corrupt?.error).toBe("This video's saved details could not be read. Start a new one.");
    expect(() => getVideoJobFor(actor, corruptId)).not.toThrow();
  });


  test("a failing edit logs its job id and error name but not the prompt", async () => {
    const actor = person("Iris");
    const now = new Date().toISOString();
    const source: VideoJob = { id: "source-iris", personId: actor.id, conversationId: null, turnId: null, companionId: null, kind: "edit", state: "done", stackJob: null, percent: 100, phase: null, position: null, prompt: "a paper boat", request: { size: "768x448", seconds: 5, seed: 1, loras: [], source_file_id: null, audience: "adult" }, error: null, files: [], temporary: false, createdAt: now, updatedAt: now };
    const warnings = spyOn(console, "warn").mockImplementation(() => {});
    const started = startVideoEditJob({ actor, conversationId: null, turnId: null, temporary: true, source, edit: { from: "x", change: "ingredients" }, run: async () => { throw new TypeError("secret prompt words"); }, adultOnly: false });
    if (!started.ok) throw new Error(started.line);
    try {
      await until(() => getVideoJobFor(actor, started.job.id)?.state === "failed");
      const lines = warnings.mock.calls.map(([line]) => String(line));
      expect(lines.some((line) => line.includes(started.job.id) && line.includes("TypeError"))).toBe(true);
      expect(lines.join(" ")).not.toContain("secret prompt words");
      expect(lines.join(" ")).not.toContain("a paper boat");
    } finally { warnings.mockRestore(); }
  });

  test("boot cancels only the active media.edit jobs this Home left on the Stack", async () => {
    const cancelled: string[] = [];
    const jobs = [
      { id: "s1", kind: "media.edit", state: "running", createdAt: "2020-01-01T00:00:00.000Z", input: { output: { dir: join(dataDir, "video-edit", "abc") } } },
      { id: "s2", kind: "clip", state: "running", createdAt: "2020-01-01T00:00:00.000Z", input: { output: { dir: join(dataDir, "video-edit", "abc") } } },
      { id: "s3", kind: "media.edit", state: "done", createdAt: "2020-01-01T00:00:00.000Z", input: { output: { dir: join(dataDir, "video-edit", "abc") } } },
      { id: "s4", kind: "media.edit", state: "running", createdAt: "2020-01-01T00:00:00.000Z", input: { output: { dir: "/elsewhere/x" } } },
      { id: "s5", kind: "media.edit", state: "running", createdAt: new Date(Date.now() + 60_000).toISOString(), input: { output: { dir: join(dataDir, "video-edit", "abc") } } },
    ];
    __setStackClientForTests({ jobs: async () => jobs, cancelJob: async (id: string) => { cancelled.push(id); return {} as never; } } as unknown as StackClient);
    resumeVideoJobs();
    const { cancelStaleStackEdits } = await import("@/lib/videos/stackEdit");
    expect(typeof cancelStaleStackEdits).toBe("function");
    await until(() => cancelled.length >= 1);
    expect(cancelled).toEqual(["s1"]);
    cancelled.length = 0;
    await cancelStaleStackEdits({ bootedAt: Date.now() + 120_000 });
    expect(cancelled).toEqual(["s1", "s5"]);
  });
});
