// YTPORT-06: a saved copy keeps its description and picture, so it still reads the same after the original is removed.
import { beforeEach, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { db } from "@/db";
import { mediaItems } from "@/db/schema";
import { __drainBackgroundWorkForTests as drain } from "@/lib/backgroundWork";
import { youtubePictureBytes } from "@/lib/media/youtubePictures";
import { __setStackClientForTests } from "@/lib/stackEngine";
import { resetDb } from "../../reset-db";
import { VIDEO, enable, household } from "../browseFixtures";

beforeEach(() => { resetDb(); __setStackClientForTests(null); });

test("saving keeps the description and the picture, even with the service gone", async () => {
  const { owner } = await household(); enable();
  const dir = mkdtempSync(join(tmpdir(), "yt-meta-"));
  const path = join(dir, "v.mp4"), thumb = join(dir, "v.jpg");
  writeFileSync(path, "hand-written video");
  writeFileSync(thumb, new Uint8Array([0xff, 0xd8, 0xff, 1]));
  __setStackClientForTests({
    privacy: async () => ({ rows: [{ id: "youtube-read" }] }),
    submitJob: async () => ({ id: "job-1", kind: "media.fetch", reason: null, state: "done", result: { items: [{ id: VIDEO, title: "Garden tour", channel: "Fixture channel", description: "How we built the beds.", path, ext: "mp4", thumbnail_path: thumb }] } }),
    releaseMediaOutput: async () => ({ released: true }),
    youtubeImage: async () => undefined,
  } as never);
  expect((await owner.post("/api/plugins/video/follows", { url: `https://youtu.be/${VIDEO}`, kind: "link" })).status).toBe(202);
  await drain();
  expect(db.select().from(mediaItems).get()?.description).toBe("How we built the beds.");
  const picture = await youtubePictureBytes("video", VIDEO);
  expect(picture?.contentType).toBe("image/jpeg");
  expect(picture?.bytes.length).toBe(4);
});
