import { afterEach, beforeEach, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { people, pictureJobs } from "@/db/schema";
import { __resetPictureJobsForTests, getPictureJob, resumePictureJobs } from "@/lib/pictures/jobs";
import { unfinishedJobs } from "@/lib/pictures/jobStore";
import { resetDb } from "./reset-db";
import { installFakeImageStack, until, type FakeImageStack } from "./pictureFixture";

let fake: FakeImageStack;
const PICTURE_RESTART_LINE = "I couldn't make that picture. It stopped when Home restarted. Ask for it again.";
const now = () => new Date().toISOString();
const request = (edit = false) => JSON.stringify({ size: "1024x1024", n: 1, seed: null, loras: [], source_file_id: null, audience: "all-ages", quality: "quick", stackBody: { prompt: "a paper boat", audience: "all-ages" }, ...(edit ? { edit: { source_id: "src-1", label: "a paper boat", method: "instruct" } } : {}) });
function addPerson(id: string) {
  db.insert(people).values({ id, displayName: id, role: "adult", avatarSeed: id, source: "local", createdAt: now(), updatedAt: now(), hlc: "1:0:test" }).run();
}
function addJob(id: string, kind: "generate" | "edit", state: "queued" | "running", stackJob: string | null = null, corrupt = false, editMeta = kind === "edit") {
  const at = now();
  db.insert(pictureJobs).values({ id, personId: "resume-person", conversationId: null, turnId: null, companionId: null, kind, purpose: null, state, stackJob, percent: 0, phase: state, position: null, prompt: "a paper boat", request: corrupt ? "{not json" : request(editMeta), error: null, files: "[]", createdAt: at, updatedAt: at, hlc: "1:0:test" }).run();
}
beforeEach(() => { resetDb(); __resetPictureJobsForTests(); addPerson("resume-person"); fake = installFakeImageStack({ pollsToFinish: 10 }); });
afterEach(() => { fake.restore(); __resetPictureJobsForTests(); });

test("a queued edit with no submit closure fails with the restart line and sends nothing to the Stack", async () => {
  addJob("queued-edit", "edit", "queued");
  __resetPictureJobsForTests();
  resumePictureJobs();
  await until(() => getPictureJob({ id: "resume-person" } as never, "queued-edit")?.state === "failed");
  const row = getPictureJob({ id: "resume-person" } as never, "queued-edit")!;
  expect(row.error).toBe(PICTURE_RESTART_LINE);
  expect(fake.submitted).toHaveLength(0);
  expect(fake.edits).toHaveLength(0);
});

test("a queued generate with no submit closure still reaches the Stack", async () => {
  addJob("queued-generate", "generate", "queued");
  __resetPictureJobsForTests();
  resumePictureJobs();
  await until(() => fake.submitted.length === 1);
  expect(fake.submitted).toHaveLength(1);
});

test("a queued cover-style generate that only records its edit chain still reaches the Stack", async () => {
  addJob("queued-cover", "generate", "queued", null, false, true);
  __resetPictureJobsForTests();
  resumePictureJobs();
  await until(() => fake.submitted.length === 1);
  expect(getPictureJob({ id: "resume-person" } as never, "queued-cover")?.state).not.toBe("failed");
  expect(fake.edits).toHaveLength(0);
});

test("a running local job with no Stack job ends failed at boot", () => {
  addJob("running-local", "edit", "running");
  __resetPictureJobsForTests();
  resumePictureJobs();
  const row = db.select().from(pictureJobs).where(eq(pictureJobs.id, "running-local")).get()!;
  expect(row.state).toBe("failed");
  expect(row.error).toBe(PICTURE_RESTART_LINE);
  expect(unfinishedJobs().some((job) => job.id === "running-local" && job.state === "running")).toBe(false);
});

test("a corrupt unfinished row does not stop the resume", async () => {
  addJob("corrupt-job", "generate", "running", null, true);
  addJob("valid-job", "generate", "queued");
  __resetPictureJobsForTests();
  expect(() => resumePictureJobs()).not.toThrow();
  expect(db.select().from(pictureJobs).where(eq(pictureJobs.id, "corrupt-job")).get()!.state).toBe("failed");
  await until(() => fake.submitted.length === 1);
});

test("a running job that has a Stack job is not failed by the sweep", () => {
  addJob("stack-running", "generate", "running", "stk-1");
  __resetPictureJobsForTests();
  resumePictureJobs();
  expect(db.select().from(pictureJobs).where(eq(pictureJobs.id, "stack-running")).get()!.state).toBe("running");
});
