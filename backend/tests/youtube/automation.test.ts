// YT-AUTO-01: explicit save-now, one-step catch-up, pause, and optional local transcript.
// Fixtures are handwritten and every Stack call is fake; no YouTube request leaves this test.
import { beforeEach, describe, expect, test } from "bun:test";
import { eq, isNull } from "drizzle-orm";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { db } from "@/db";
import { mediaItems, mediaSources, people, transcripts } from "@/db/schema";
import { __drainBackgroundWorkForTests as drain } from "@/lib/backgroundWork";
import { __setTranscriptStackClientForTests } from "@/lib/transcripts/stack";
import { __setStackClientForTests } from "@/lib/stackEngine";
import serviceWall from "@maipai/spec/vocab/service-wall.json";
import { __setYouTubeBackgroundUsageForTests } from "@/lib/media/youtubeSaved";
import { filterWebVideos, webVideoRoutes, WEB_VIDEO_OPERATIONS, type WebVideo } from "@/lib/media/webWatch";
import { TestClient } from "../client";
import { resetDb } from "../reset-db";
import { setHouseholdSettingValue } from "@/lib/settings";

const CHANNEL = "https://www.youtube.com/channel/UCabcdefghijabcdefghij12";
const IDS = ["aaaaaaaaaaa", "bbbbbbbbbbb", "ccccccccccc", "ddddddddddd"];

beforeEach(() => { resetDb(); __setStackClientForTests(null); __setTranscriptStackClientForTests(null); __setYouTubeBackgroundUsageForTests(0); setHouseholdSettingValue("youtube.enabled", true); });

async function household() {
  const owner = new TestClient();
  const { person } = await (await owner.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" })).json() as { person: { id: string } };
  const add = async (name: string, role: string) => {
    const { id } = await (await owner.post("/api/people", { displayName: name, role, secret: "0000" })).json() as { id: string };
    const client = new TestClient();
    await client.post("/api/auth/verify-secret", { personId: id, secret: "0000" });
    return { id, client };
  };
  return { owner, me: person.id, child: await add("Pippa", "child"), teen: await add("Rover", "teen") };
}

function fixture(options: { holdFeed?: boolean } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "yt-auto-fixture-"));
  const asked: Array<Record<string, unknown>> = [];
  const files = new Map<string, string>();
  let releaseFeed!: () => void;
  let markStarted!: () => void;
  const blocked = new Promise<void>((resolve) => { releaseFeed = resolve; });
  const started = new Promise<void>((resolve) => { markStarted = resolve; });
  IDS.forEach((id) => { const path = join(dir, `${id}.mp4`); writeFileSync(path, `handwritten ${id}`); files.set(id, path); });
  __setStackClientForTests({
    privacy: async () => ({ rows: [{ id: "youtube-read" }] }),
    youtubeFeed: async () => { if (options.holdFeed) { markStarted(); await blocked; } return { channel_id: "UCabcdefghijabcdefghij12", channel_title: "Fixture", items: IDS.map((id, i) => ({ id, title: `Fixture ${id}`, published: `2026-12-${String(4 - i).padStart(2, "0")}` })) }; },
    submitJob: async ({ input }: { input: Record<string, unknown> }) => {
      asked.push(input);
      const ids = input.playlist ? IDS.slice(2, 2 + Number(input.max_items)) : [String(input.url).split("v=")[1]!];
      return { id: `job-${asked.length}`, kind: "media.fetch", state: "done", result: { items: ids.map((id) => ({ id, title: `Fixture ${id}`, channel: "Fixture", channel_id: "UCabcdefghijabcdefghij12", upload_date: "20261201", path: files.get(id), ext: "mp4" })) } };
    }, releaseMediaOutput: async () => ({ released: true }),
  } as never);
  return { asked, releaseFeed, started };
}

const source = () => db.select().from(mediaSources).where(isNull(mediaSources.deletedAt)).get()!;
const itemRows = () => db.select().from(mediaItems).where(isNull(mediaItems.deletedAt)).all();
const addFollow = (client: TestClient, person_id?: string) => client.post("/api/plugins/video/follows", { url: CHANNEL, kind: "channel", ...(person_id ? { person_id } : {}) });

describe("YT-AUTO-01", () => {
  test("save-now fetches the requested number newest not-yet-archived videos", async () => {
    const { owner } = await household(); const stack = fixture();
    await addFollow(owner); await drain();
    const row = source();
    const result = await owner.post(`/api/plugins/video/follows/${row.id}/save-now`, { count: 2 });
    expect(result.status).toBe(202); await drain();
    expect(itemRows().length).toBe(4);
    expect(stack.asked.slice(-2).every((input) => input.person_initiated === true && input.playlist === false)).toBe(true);
  });

  test("catch-up is one older playlist step and sends nothing at the background cap", async () => {
    const { owner } = await household(); const stack = fixture();
    __setYouTubeBackgroundUsageForTests(serviceWall.services.youtube.daily_cap_background);
    await addFollow(owner); await drain();
    const before = stack.asked.length;
    const result = await owner.post(`/api/plugins/video/follows/${source().id}/catch-up`, { count: 2 });
    expect(result.status).toBe(202); await drain();
    expect(stack.asked).toHaveLength(before);
  });

  test("catch-up asks for one older playlist batch with background attribution", async () => {
    const { owner } = await household(); const stack = fixture();
    __setYouTubeBackgroundUsageForTests(0);
    await addFollow(owner); await drain();
    const result = await owner.post(`/api/plugins/video/follows/${source().id}/catch-up`, { count: 2 });
    expect(result.status).toBe(202); await drain();
    expect(stack.asked.at(-1)).toMatchObject({ playlist: true, max_items: 2, archive_key: source().id, person_initiated: false });
  });

  test("pause stops an already queued save before its download", async () => {
    const { owner } = await household(); const stack = fixture({ holdFeed: true });
    await addFollow(owner);
    await stack.started;
    const row = source();
    expect((await owner.post("/api/plugins/video/follows/pause", { person_id: row.ownerPersonId, paused: true })).status).toBe(200);
    stack.releaseFeed();
    await drain();
    expect(stack.asked).toHaveLength(0);
  });

  test("saved video transcription is queued only when the household setting is on", async () => {
    const { owner } = await household(); fixture();
    let queued = 0;
    __setTranscriptStackClientForTests({ transcribeJob: async () => { queued++; return { language: "en", segments: [{ id: "s1", start: 0, end: 1, text: "hello" }], engine: "fixture", model_id: "fixture" }; } });
    await addFollow(owner); await drain();
    expect(queued).toBe(0);
    expect(db.select().from(transcripts).all()).toHaveLength(0);
    expect((await owner.put("/api/settings", { scope: "household", key: "youtube.transcribe_saved", value: true })).status).toBe(200);
    db.update(mediaSources).set({ paused: false }).run();
    expect((await owner.post(`/api/plugins/video/follows/${source().id}/save-now`, { count: 2 })).status).toBe(202); await drain();
    expect(queued).toBeGreaterThan(0);
  });

  test("manual transcription action queues only gated saved YouTube videos", async () => {
    const { owner } = await household(); fixture();
    let queued = 0;
    __setTranscriptStackClientForTests({ transcribeJob: async () => { queued++; return { language: "en", segments: [{ id: "s1", start: 0, end: 1, text: "hello" }], engine: "fixture", model_id: "fixture" }; } });
    await addFollow(owner); await drain();
    const result = await owner.post(`/api/plugins/video/actions/youtube-transcribe/${IDS[0]}`, {});
    expect(result.status).toBe(202);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(queued).toBeGreaterThanOrEqual(1);
  });

  test("a child cannot manage another person's follow and every endpoint refuses an unapproved video", async () => {
    const { owner, child } = await household(); fixture();
    await addFollow(owner); await drain();
    const row = source();
    expect((await child.client.post(`/api/plugins/video/follows/${row.id}/save-now`, { count: 1 })).status).toBe(403);
    expect((await child.client.post(`/api/plugins/video/follows/${row.id}/catch-up`, { count: 1 })).status).toBe(403);
    expect((await child.client.post("/api/plugins/video/follows/pause", { person_id: row.ownerPersonId, paused: true })).status).toBe(403);
    const unapproved: WebVideo = { videoId: "unapproved01", channelId: "UCabcdefghijabcdefghij12", title: "Fixture", rating: null };
    expect(filterWebVideos({ person: db.select().from(people).where(eq(people.id, child.id)).get() as never }, [unapproved])).toEqual([]);
    const routes = webVideoRoutes(() => unapproved, Object.fromEntries(Object.keys(WEB_VIDEO_OPERATIONS).map((key) => [key, (c: { text: (s: string) => Response }) => c.text("sent")])) as never);
    for (const operation of Object.values(WEB_VIDEO_OPERATIONS)) {
      const cookie = (child.client as unknown as { cookie: string }).cookie;
      const path = operation.path.replace(":videoId", unapproved.videoId).replace("*", "index.m3u8");
      expect((await routes.request(`https://localhost${path}`, { method: operation.method, headers: { host: "localhost", cookie } })).status).toBe(404);
    }
  });
});
