import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { resetDb } from "./reset-db";
import { dataDir } from "@/lib/paths";
import { __resetVideoJobsForTests, resumeVideoJobs } from "@/lib/videos/jobs";
import { __setStackEditTimingForTests } from "@/lib/videos/stackEdit";
import { __setStackClientForTests, __resetStackEngineForTests, type StackClient } from "@/lib/stackEngine";
import { installFakeVideoStack, type FakeVideoStack } from "./videoFixture";
import { until } from "./pictureFixture";

let fake: FakeVideoStack;
beforeEach(() => { resetDb(); __resetVideoJobsForTests(); fake = installFakeVideoStack(); });
afterEach(() => { fake.restore(); __resetVideoJobsForTests(); __setStackEditTimingForTests(null); __resetStackEngineForTests(); });

describe("video boot safety", () => {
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
