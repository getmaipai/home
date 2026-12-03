import { expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { people, pictureJobs } from "@/db/schema";
import { __clearPictureStoreForTests, saveJob, type PictureJob } from "@/lib/pictures/jobStore";
import { resetDb } from "./reset-db";

const now = () => new Date().toISOString();
test("a request-only change is written", () => {
  resetDb();
  __clearPictureStoreForTests();
  const at = now();
  db.insert(people).values({ id: "request-person", displayName: "request-person", role: "adult", avatarSeed: "request-person", source: "local", createdAt: at, updatedAt: at, hlc: "1:0:test" }).run();
  const job: PictureJob = { id: "request-job", personId: "request-person", conversationId: null, turnId: null, companionId: null, kind: "generate", state: "queued", stackJob: null, percent: 0, phase: "queued", position: null, prompt: "a paper boat", request: { size: "1024x1024", n: 1, seed: null, loras: [], source_file_id: null, audience: "all-ages", quality: "quick", stackBody: { prompt: "a paper boat", audience: "all-ages" } } as PictureJob["request"], error: null, files: [], temporary: false, createdAt: at, updatedAt: at };
  saveJob(job);
  (job.request as any).profile = { name: "p" };
  delete job.request.tier;
  job.request.wordsNote = "x";
  saveJob(job);
  const row = db.select().from(pictureJobs).where(eq(pictureJobs.id, job.id)).get()!;
  expect(JSON.parse(row.request).profile).toEqual({ name: "p" });
  expect(JSON.parse(row.request).wordsNote).toBe("x");
  const unchangedAt = row.updatedAt;
  saveJob(job);
  expect(db.select().from(pictureJobs).where(eq(pictureJobs.id, job.id)).get()!.updatedAt).toBe(unchangedAt);
});
