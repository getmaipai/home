import { afterEach, beforeEach, expect, test } from "bun:test";
import { TestClient } from "./client";
import { resetDb } from "./reset-db";
import { __resetRateLimiterForTests } from "@/lib/rateLimiter";
import { __setStackClientForTests } from "@/lib/stackEngine";
import type { StackClient } from "@/lib/stack/client";

const seen: { method: string; path: string }[] = [];
const stack = { voiceMakeCall: async (method: string, path: string) => { seen.push({ method, path }); return new Response(JSON.stringify({ job: "job-1", state: "running", progress: 12 }), { status: 202, headers: { "content-type": "application/json" } }); } } as unknown as StackClient;
beforeEach(() => { resetDb(); __resetRateLimiterForTests(); seen.length = 0; __setStackClientForTests(stack); });
afterEach(() => __setStackClientForTests(null));

test("make-voice routes need a signed-in member and pass the Stack's answer through", async () => {
  expect((await new TestClient().post("/api/voice/make/train", { dataset: "ds-1" })).status).toBe(401);
  const owner = new TestClient();
  await owner.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  const started = await owner.post("/api/voice/make/train", { dataset: "ds-1" });
  expect(started.status).toBe(202);
  expect(await started.json()).toMatchObject({ job: "job-1", state: "running" });
  expect(seen).toEqual([{ method: "POST", path: "/v1/voice/train" }]);
  expect((await owner.get("/api/voice/make/train/job-1")).status).toBe(202);
  expect((await owner.post("/api/voice/make/train", {})).status).toBe(400);
});
test("finish needs a job, a dataset and a name", async () => {
  const owner = new TestClient();
  await owner.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  expect((await owner.post("/api/voice/make/finish", { job: "job-1" })).status).toBe(400);
});
