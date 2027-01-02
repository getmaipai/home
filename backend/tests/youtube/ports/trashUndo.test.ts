// YTPORT-07: a removed saved copy can be brought back while it is in the trash.
import { beforeEach, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { __drainBackgroundWorkForTests as drain } from "@/lib/backgroundWork";
import { __setStackClientForTests } from "@/lib/stackEngine";
import { resetDb } from "../../reset-db";
import { VIDEO, enable, household, rows } from "../browseFixtures";

beforeEach(() => { resetDb(); __setStackClientForTests(null); });

async function saved() {
  const home = await household(); enable();
  const path = join(mkdtempSync(join(tmpdir(), "yt-trash-")), "v.mp4");
  writeFileSync(path, "hand-written video");
  __setStackClientForTests({
    privacy: async () => ({ rows: [{ id: "youtube-read" }] }),
    submitJob: async () => ({ id: "job-1", kind: "media.fetch", reason: null, state: "done", result: { items: [{ id: VIDEO, title: "Garden tour", channel: "Fixture channel", path, ext: "mp4" }] } }),
    releaseMediaOutput: async () => ({ released: true }),
  } as never);
  expect((await home.owner.post("/api/plugins/video/follows", { url: `https://youtu.be/${VIDEO}`, kind: "link" })).status).toBe(202);
  await drain();
  return home;
}
const offline = async (client: Awaited<ReturnType<typeof saved>>["owner"]) => (await rows(client, { scope: "youtube-offline" })).map((row) => row.video_id);

test("removing and bringing back a saved copy", async () => {
  const { owner, child } = await saved();
  expect(await offline(owner)).toEqual([VIDEO]);
  expect((await owner.request(`/api/plugins/video/offline/${VIDEO}`, { method: "DELETE" })).status).toBe(200);
  expect(await offline(owner)).toEqual([]);
  const removed = await rows(owner, { scope: "youtube-offline-removed" });
  expect(removed).toEqual([expect.objectContaining({ id: VIDEO, title: "Garden tour" })]);
  expect(await rows(child.client, { scope: "youtube-offline-removed" })).toEqual([]);
  expect((await child.client.post(`/api/plugins/video/offline/${VIDEO}/restore`, {})).status).not.toBe(200);
  expect((await owner.post(`/api/plugins/video/offline/${VIDEO}/restore`, {})).status).toBe(200);
  expect(await offline(owner)).toEqual([VIDEO]);
  expect(await rows(owner, { scope: "youtube-offline-removed" })).toEqual([]);
});

test("restoring something that is not in the trash is refused", async () => {
  const { owner } = await saved();
  expect((await owner.post(`/api/plugins/video/offline/${VIDEO}/restore`, {})).status).toBe(404);
});
