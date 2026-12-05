import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { people, videoJobs } from "@/db/schema";
import { createBenchPeople } from "../../../scripts/bench/conversationRunner";
import { resetDb } from "../../../tests/reset-db";
import { __setStackClientForTests } from "@/lib/stackEngine";
import type { StackClient } from "@/lib/stack/client";
import { __setAgeCheckRunnerForTests } from "@/lib/pictures/ageCheck";
import { __setKeyframesForTests } from "@/lib/pictures/keyframes";
import { __resetVideoJobsForTests, resumeVideoJobs } from "./jobs";

let resultPath = "";
let stackReads = 0;
let stackSubmits = 0;
let actorId = "";
const now = "2026-12-05T12:00:00.000Z";

beforeEach(() => {
  resetDb();
  __resetVideoJobsForTests();
  const actor = createBenchPeople().owner;
  actorId = actor.id;
  resultPath = join(process.cwd(), "data-scratch", "edit-id-result", "edited.mp4");
  mkdirSync(join(process.cwd(), "data-scratch", "edit-id-result"), { recursive: true });
  const bytes = new Uint8Array(2048);
  bytes.set([0, 0, 0, 32, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d]);
  writeFileSync(resultPath, bytes);
  stackReads = 0;
  stackSubmits = 0;
  const stack = {
    jobs: async () => [],
    job: async (id: string) => {
      expect(id).toBe("recorded-edit-stack-id");
      stackReads++;
      return { id, kind: "media.edit", role: null, state: "done", percent: 100, completedBytes: 0, totalBytes: 0, status: "done", position: null, input: {}, result: { path: resultPath, duration_s: 5, width: 640, height: 360, audio_codec: null, elapsed_ms: 100 }, reason: null, createdAt: now, updatedAt: now };
    },
    submitJob: async () => { stackSubmits++; throw new Error("must not resubmit"); },
  } as unknown as StackClient;
  __setStackClientForTests(stack);
  __setAgeCheckRunnerForTests(async (images) => images.map(() => ({ ok: true as const, verdict: { people_count: 0, apparent_min_age_estimate: null, label: "none" as const, is_nude_or_sexual: false, confidence: 1 } })));
  __setKeyframesForTests(async () => [new Uint8Array([0xff, 0xd8, 0xff, 0xe0, ...new Array(120).fill(1)])]);
  db.insert(videoJobs).values({ id: "edit-restart", personId: actor.id, conversationId: null, turnId: null, companionId: null, kind: "edit", state: "running", stackJob: "recorded-edit-stack-id", percent: 44, phase: "editing", position: null, prompt: "Make it brighter", request: JSON.stringify({ size: "640x360", seconds: 5, seed: null, loras: [], source_file_id: null, audience: "all-ages", edit: { from: "source-job", change: "grade" } }), error: null, files: "[]", createdAt: now, updatedAt: now, hlc: "1:0:abcdef" }).run();
});

afterEach(() => {
  __setStackClientForTests(null);
  __setAgeCheckRunnerForTests(null);
  __setKeyframesForTests(null);
  __resetVideoJobsForTests();
  rmSync(join(process.cwd(), "data-scratch", "edit-id-result"), { recursive: true, force: true });
});

describe("edit job restart recovery", () => {
  test("reattaches to the saved Stack job id and never submits another edit", async () => {
    resumeVideoJobs();
    const deadline = Date.now() + 5000;
    let state = "running";
    while (state === "running" && Date.now() < deadline) {
      await Bun.sleep(10);
      state = db.select({ state: videoJobs.state }).from(videoJobs).where(eq(videoJobs.id, "edit-restart")).get()!.state;
    }
    expect(stackReads).toBeGreaterThan(0);
    expect(stackSubmits).toBe(0);
    expect(state).toBe("done");
  });
});
