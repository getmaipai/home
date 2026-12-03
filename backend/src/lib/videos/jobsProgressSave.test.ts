import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { db, sqlite } from "@/db";
import { people } from "@/db/schema";
import { eq } from "drizzle-orm";
import { resetDb } from "../../../tests/reset-db";
import { installFakeVideoStack, type FakeVideoStack } from "../../../tests/videoFixture";
import { __setVideosFetchForTests, type StackVideoJob } from "./stack";
import { __setVideoPollMsForTests, __setWatchQueueRefreshForTests, __watchVideoJobForTests, type VideoJob } from "./jobs";
import type { PersonRow } from "@/types";

let fake: FakeVideoStack;

beforeEach(() => {
  resetDb();
  fake = installFakeVideoStack({ pollsToFinish: 41 });
});

afterEach(() => {
  fake.restore();
  __setVideoPollMsForTests(null);
  __setWatchQueueRefreshForTests(null);
});

describe("video job progress persistence", () => {
  test("persists progress buckets and refreshes the household queue on transitions", async () => {
    const now = new Date().toISOString();
    db.insert(people).values({ id: "person-progress", displayName: "sage", role: "adult", avatarSeed: "progress", source: "test", createdAt: now, updatedAt: now, hlc: "1:0:abcdef" }).run();
    const actor = db.select().from(people).where(eq(people.id, "person-progress")).get()! as PersonRow;
    let polls = 0;
    __setVideosFetchForTests((async (input, init) => {
      const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
      const method = (init?.method ?? "GET").toUpperCase();
      if (url.pathname === "/v1/videos/generations/vjob-1" && method === "GET") {
        polls += 1;
        const done = polls >= 41;
        const body: StackVideoJob = { job: "vjob-1", state: done ? "done" : "running", phase: done ? "ready" : "rendering", progress: done ? 100 : 0, phase_progress: null, position: null, error: null, code: null, data: done ? [{ url: "/v1/videos/generations/vjob-1/video.mp4", poster_url: "/v1/videos/generations/vjob-1/poster.jpg", content_type: "video/mp4" }] : [] };
        return new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });
      }
      if (url.pathname.endsWith("/video.mp4")) { const bytes = new Uint8Array(2048); bytes.set([0, 0, 0, 32, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d]); return new Response(bytes, { headers: { "content-type": "video/mp4" } }); }
      if (url.pathname.endsWith("/poster.jpg")) { const bytes = new Uint8Array(512); bytes.set([0xff, 0xd8, 0xff, 0xe0]); return new Response(bytes, { headers: { "content-type": "image/jpeg" } }); }
      if (init?.method === "DELETE") return new Response("{}", { headers: { "content-type": "application/json" } });
      return new Response(JSON.stringify({ error: "Missing fake route", code: "not_found" }), { status: 404, headers: { "content-type": "application/json" } });
    }) as typeof fetch);
    let queueRefreshes = 0;
    __setWatchQueueRefreshForTests(() => { queueRefreshes += 1; });
    let writes = 0;
    const realPrepare = sqlite.prepare.bind(sqlite);
    (sqlite as unknown as { prepare: unknown }).prepare = (sql: string) => {
      if (/insert\s+into\s+["`]?video_jobs/i.test(sql)) writes += 1;
      return realPrepare(sql);
    };
    try {
      const job: VideoJob = { id: "video-progress-test", personId: actor.id, conversationId: null, turnId: null, companionId: null, kind: "generate", state: "running", stackJob: "vjob-1", percent: 0, phase: null, position: null, prompt: "A small boat", request: { size: "832x480", seconds: 5, seed: null, loras: [], source_file_id: null, audience: "adult" }, error: null, files: [], temporary: false, createdAt: now, updatedAt: now };
      const running = __watchVideoJobForTests(job, actor);
      const deadline = Date.now() + 10_000;
      while (job.state !== "done" && Date.now() < deadline) await Bun.sleep(10);
      await running;
      expect(job.state).toBe("done");
      expect(writes).toBeLessThanOrEqual(25);
      expect(queueRefreshes).toBeLessThan(8);
    } finally {
      (sqlite as unknown as { prepare: unknown }).prepare = realPrepare;
    }
  }, 15_000);
});
