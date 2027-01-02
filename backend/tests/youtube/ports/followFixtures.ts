// A followed channel against a Stack that answers from memory. Every id is made up and nothing leaves the test.
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isNull } from "drizzle-orm";
import { db } from "@/db";
import { mediaItems } from "@/db/schema";
import { __drainBackgroundWorkForTests as drain } from "@/lib/backgroundWork";
import { __setStackClientForTests } from "@/lib/stackEngine";
import { CHANNEL_ID, enable, household } from "../browseFixtures";

export const VIDEOS = ["aaaaaaaaaaa", "bbbbbbbbbbb", "ccccccccccc"];

export type Upload = { id: string; published: string; short?: boolean };
export const recent = (): Upload[] => VIDEOS.map((id, i) => ({ id, published: new Date(Date.now() + (VIDEOS.length - i) * 60_000).toISOString() }));

export function followStack(uploads: Upload[]) {
  const dir = mkdtempSync(join(tmpdir(), "yt-follow-"));
  const asked: Array<Record<string, unknown>> = [];
  const jobs = new Map<string, unknown>();
  let sessions = 0;
  const done = (id: string, videoId: string) => {
    const path = join(dir, `${videoId}.mp4`);
    writeFileSync(path, `hand-written bytes ${videoId}`);
    return { id, kind: "media.fetch", reason: null, state: "done", result: { items: [{ id: videoId, title: `Garden tour ${videoId}`, channel: "Fixture channel", channel_id: CHANNEL_ID, upload_date: "2026-12-30", path, ext: "mp4", view_count: 1_234_567 }] } };
  };
  __setStackClientForTests({
    privacy: async () => ({ rows: [{ id: "youtube-read" }] }),
    youtubeFeed: async () => ({ channel_id: CHANNEL_ID, channel_title: "Fixture channel", items: uploads.map((item) => ({ title: `Garden tour ${item.id}`, ...item })) }),
    submitJob: async ({ input }: { input: Record<string, unknown> }) => {
      asked.push(input);
      const job = done(`job-${asked.length}`, String(input.url).split("v=")[1]!);
      jobs.set(job.id, job);
      return job;
    },
    job: async (id: string) => { const job = jobs.get(id); if (!job) throw new Error("no such job"); return job; },
    releaseMediaOutput: async () => ({ released: true }),
    youtubeSession: async () => { sessions++; throw new Error("a saved copy needs no session"); },
  } as never);
  return { asked, jobs, done, sessions: () => sessions };
}

export async function followChannel(auto: Record<string, unknown> = {}) {
  const home = await household(); enable();
  const made = await home.owner.post("/api/plugins/video/follows", { url: `https://www.youtube.com/channel/${CHANNEL_ID}`, kind: "channel", auto });
  await drain();
  return { ...home, id: ((await made.json()) as { id: string }).id };
}

export const savedIds = (): string[] => db.select().from(mediaItems).where(isNull(mediaItems.deletedAt)).all().map((row) => row.externalId ?? "").sort();
