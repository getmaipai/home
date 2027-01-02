// YTUI-24: a running save shows how much has arrived, from the engine's completedBytes and totalBytes.
import { beforeEach, expect, test } from "bun:test";
import { __drainBackgroundWorkForTests as drain } from "@/lib/backgroundWork";
import { __setStackClientForTests } from "@/lib/stackEngine";
import { resetDb } from "../../reset-db";
import { followChannel, followStack, recent } from "./followFixtures";

beforeEach(() => { resetDb(); __setStackClientForTests(null); });

test("a running save shows its size and percent", async () => {
  followStack(recent().slice(0, 1));
  const home = await followChannel();
  const running = { id: "j1", kind: "media.fetch", state: "running", reason: null, result: null, completedBytes: 1_048_576, totalBytes: 4_194_304 };
  let release = false;
  __setStackClientForTests({ privacy: async () => ({ rows: [{ id: "youtube-read" }] }), submitJob: async () => running, job: async () => release ? { ...running, state: "failed" } : running, releaseMediaOutput: async () => ({}) } as never);
  await home.owner.post("/api/plugins/video/follows", { url: "https://www.youtube.com/watch?v=fffffffffff", kind: "link" });
  let meta = "";
  for (let i = 0; i < 100 && !meta.includes("MB"); i++) {
    await new Promise((resolve) => setTimeout(resolve, 100));
    meta = ((await (await home.owner.post("/api/plugins/video/data/channels", { scope: "youtube-downloads" })).json()) as Array<{ meta: string }>)[0]?.meta ?? "";
  }
  release = true;
  await drain();
  expect(meta).toBe("25% \u00b7 1.0 MB of 4.0 MB");
});
