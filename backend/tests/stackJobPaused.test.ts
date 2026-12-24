import { expect, test } from "bun:test";
import { createStackClient } from "@/lib/stack/client";

const base = { id: "j1", kind: "image", role: "image", state: "running", percent: 0, completedBytes: 0, totalBytes: 0, status: "running", position: null, input: null, result: null, reason: null, createdAt: "2026-12-24T10:00:00.000Z", updatedAt: "2026-12-24T10:00:01.000Z" };
const clientFor = (job: Record<string, unknown>) => createStackClient({ fetch: (async () => Response.json({ job })) as unknown as typeof fetch });

test("a job the Stack froze for chat, vision or voice keeps paused_for and paused_since", async () => {
  const job = await clientFor({ ...base, paused_for: "vision", paused_since: "2026-12-24T10:00:02.000Z" }).job("j1");
  expect(job.paused_for).toBe("vision"); expect(job.paused_since).toBe("2026-12-24T10:00:02.000Z");
});
test("an older Stack without the field, or a value Home does not know, reads as not paused", async () => {
  const plain = await clientFor(base).job("j1");
  expect(plain.paused_for).toBeUndefined(); expect(plain.paused_since).toBeUndefined();
  expect((await clientFor({ ...base, paused_for: "coffee" }).job("j1")).paused_for).toBeUndefined();
});
