// MEDIA-ONLINE-01: saved copies and followed channels, end to end through the routes with a hand-written fake Stack. No request
// ever leaves the test; the video ids and channel ids below are made up.
import { beforeEach, describe, expect, test } from "bun:test";
import { eq, isNull } from "drizzle-orm";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TestClient } from "../client";
import { resetDb } from "../reset-db";
import { setHouseholdSettingValue } from "@/lib/settings";
import { db } from "@/db";
import { mediaItems, mediaSources, people } from "@/db/schema";
import { __drainBackgroundWorkForTests as drain } from "@/lib/backgroundWork";
import { readableItem } from "@/lib/media/access";
import { runDueYouTubeChecks } from "@/lib/media/youtubeSaved";
import { ContentRating } from "@maipai/spec/ratings/ts/contentRating";
import { putStamp } from "@/lib/filter/stamps";
import { StackError } from "@/lib/stack/errors";
import { __setStackClientForTests } from "@/lib/stackEngine";
import type { PersonRow } from "@/types";

const CHANNEL_ID = "UCabcdefghijabcdefghij12";
const CHANNEL = `https://www.youtube.com/channel/${CHANNEL_ID}`;
const VIDEOS = ["aaaaaaaaaaa", "bbbbbbbbbbb", "ccccccccccc"];
const LINK = `https://youtu.be/${VIDEOS[0]}`;

beforeEach(() => { resetDb(); __setStackClientForTests(null); setHouseholdSettingValue("youtube.enabled", true); });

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

/** A Stack that answers from memory: one small file per asked video, plus what it was asked. */
function fakeStack(options: { wall?: boolean; feed?: boolean; feedCode?: string; quiet?: boolean; gone?: string } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "yt-fixture-"));
  const asked: Array<Record<string, unknown>> = [];
  const released: string[] = [];
  let feeds = 0;
  const entry = (id: string) => {
    const path = join(dir, `${id}.mp4`);
    writeFileSync(path, `hand-written bytes ${id}`);
    return { id, title: `Garden tour ${id}`, channel: "Fixture channel", channel_id: CHANNEL_ID, upload_date: `2026-12-${30 - VIDEOS.indexOf(id)}`, path, ext: "mp4" };
  };
  __setStackClientForTests({
    privacy: async () => ({ rows: options.wall === false ? [] : [{ id: "youtube-read" }] }),
    youtubeFeed: async (body: Record<string, unknown>) => {
      feeds++;
      if (options.feed === false) throw new StackError("unknown", "feed refused", { status: 404, body: JSON.stringify({ code: options.feedCode ?? "no_feed" }) });
      return { channel_id: CHANNEL_ID, channel_title: "Fixture channel", items: VIDEOS.map((id, i) => ({ id, title: `Garden tour ${id}`, published: `2026-12-${30 - i}` })) };
    },
    submitJob: async ({ input }: { input: Record<string, unknown> }) => {
      asked.push(input);
      const ids = input.playlist ? VIDEOS.slice(0, input.max_items as number) : [String(input.url).split("v=")[1]!];
      const base = { id: `job-${asked.length}`, kind: "media.fetch", reason: null as string | null };
      if (options.quiet) return { ...base, state: "failed", reason: "slow down", result: { code: "rate_limited", quiet_until: "2099-01-01T00:00:00.000Z" } };
      if (options.gone && ids.includes(options.gone)) return { ...base, state: "failed", reason: "gone", result: { code: "unavailable" } };
      return { ...base, state: "done", result: { items: ids.map(entry) } };
    },
    releaseMediaOutput: async (id: string) => { released.push(id); return { released: true }; },
  } as never);
  return { asked, released, feeds: () => feeds };
}

const items = () => db.select().from(mediaItems).where(isNull(mediaItems.deletedAt)).all();
const sources = () => db.select().from(mediaSources).where(isNull(mediaSources.deletedAt)).all();
const person = (id: string) => db.select().from(people).where(eq(people.id, id)).get() as PersonRow;
const follow = (client: TestClient, body: Record<string, unknown>) => client.post("/api/media/fetch", { url: CHANNEL, kind: "channel", ...body });

describe("who may add", () => {
  test("a child, a teen and a non-YouTube address add nothing and ask the Stack nothing", async () => {
    const { owner, child, teen } = await household();
    const stack = fakeStack();
    for (const client of [child.client, teen.client]) {
      expect((await client.post("/api/media/fetch", { url: LINK })).status).toBe(403);
      expect((await client.post("/api/plugins/video/follows", { url: CHANNEL, kind: "channel" })).status).toBeGreaterThanOrEqual(403);
    }
    for (const url of ["https://example.com/watch?v=aaaaaaaaaaa", "http://youtu.be/aaaaaaaaaaa", "https://vimeo.com/1"]) {
      expect((await owner.post("/api/media/fetch", { url })).status).toBe(400);
    }
    expect((await follow(owner, { person_id: "person-missing1" })).status).toBe(400);
    expect((await follow(owner, { auto: { max_per_check: 500 } })).status).toBe(400);
    await drain();
    expect(sources()).toHaveLength(0);
    expect(stack.asked).toHaveLength(0);
  });

  test("without the service wall nothing is asked for", async () => {
    const { owner } = await household();
    const stack = fakeStack({ wall: false });
    expect((await owner.post("/api/media/fetch", { url: LINK })).status).toBe(202);
    await drain();
    expect(stack.asked).toHaveLength(0);
    expect(stack.feeds()).toBe(0);
    expect(sources()[0]!.lastStatus).toBe("failed");
  });
});

describe("saving and following", () => {
  test("a pasted link is saved once, for its follower, and the job folder is released", async () => {
    const { owner, child } = await household();
    const stack = fakeStack();
    expect((await owner.post("/api/media/fetch", { url: LINK, person_id: child.id })).status).toBe(202);
    await drain();
    expect(stack.asked).toEqual([{ url: `https://www.youtube.com/watch?v=${VIDEOS[0]}`, kind: "video", quality: "1080", playlist: false, person_initiated: true }]);
    expect(stack.released).toEqual(["job-1"]);
    expect(items()).toHaveLength(1);
    expect(sources()[0]).toMatchObject({ ownerPersonId: child.id, lastStatus: "ok" });
  });

  for (const feed of [true, false]) {
    test(`two followers, two each, one download per video (${feed ? "feed" : "no feed route"})`, async () => {
      const { owner, child, teen } = await household();
      const stack = fakeStack({ feed });
      await follow(owner, { person_id: child.id });
      await follow(owner, { person_id: teen.id });
      await drain();
      for (const id of [child.id, teen.id]) {
        const source = sources().find((row) => row.ownerPersonId === id)!;
        expect(items().filter((row) => row.sourceId === source.id).map((row) => row.externalId).sort()).toEqual(VIDEOS.slice(0, 2));
      }
      if (feed) {
        expect(stack.asked.map((input) => input.person_initiated)).toEqual([true, true]);
        expect(stack.feeds()).toBe(2);
      }
    });
  }

  test("one scheduled run reads a shared channel's feed once, in the background", async () => {
    const { owner, child, teen } = await household();
    fakeStack({ wall: false });
    await follow(owner, { person_id: child.id });
    await follow(owner, { person_id: teen.id });
    await drain();
    db.update(mediaSources).set({ lastCheckedAt: null }).run();
    const stack = fakeStack();
    runDueYouTubeChecks();
    await drain();
    expect(stack.feeds()).toBe(1);
    expect(stack.asked.length).toBeGreaterThan(0);
    expect(stack.asked.map((input) => input.person_initiated)).toEqual([false, false]);
    expect(items()).toHaveLength(4);
  });

  test("a person feed read omits background while a scheduled feed read opts in", async () => {
    const { owner, child } = await household();
    const bodies: Array<Record<string, unknown>> = [];
    const stack = fakeStack();
    const client = {
      privacy: async () => ({ rows: [{ id: "youtube-read" }] }),
      youtubeFeed: async (body: Record<string, unknown>) => { bodies.push(body); return { channel_id: CHANNEL_ID, channel_title: "Fixture channel", items: VIDEOS.slice(0, 1).map((id) => ({ id, title: id, published: null })) }; },
      submitJob: async ({ input }: { input: Record<string, unknown> }) => { stack.asked.push(input); return { id: "job-person", kind: "media.fetch", state: "done", result: { items: [] } }; },
      releaseMediaOutput: async () => ({ released: true }),
    };
    __setStackClientForTests(client as never);
    await follow(owner, { person_id: child.id });
    await drain();
    expect(bodies).toEqual([{ channel: CHANNEL }]);
    db.update(mediaSources).set({ lastCheckedAt: null }).run();
    runDueYouTubeChecks();
    await drain();
    expect(bodies.at(-1)).toEqual({ channel: CHANNEL, background: true });
  });

  test("only no_feed permits playlist fallback; service wall refusals do not", async () => {
    const { owner } = await household();
    for (const code of ["not_found", "service_stopped", "service_cap"]) {
      const stack = fakeStack({ feed: false, feedCode: code });
      await follow(owner, {});
      await drain();
      expect(stack.asked).toHaveLength(0);
      expect(sources()[0]!.lastStatus).toBe(code === "no_feed" ? "ok" : ["service_stopped", "service_cap"].includes(code) ? "quiet" : "failed");
      db.delete(mediaSources).run();
    }
    const fallback = fakeStack({ feed: false, feedCode: "no_feed" });
    await follow(owner, {});
    await drain();
    expect(fallback.asked).toHaveLength(1);
  });

  test("a quiet answer stops the run, is not retried, and rests until the Stack's time", async () => {
    const { owner, child, teen } = await household();
    fakeStack({ wall: false });
    await follow(owner, { person_id: child.id });
    await follow(owner, { person_id: teen.id });
    await drain();
    db.update(mediaSources).set({ lastCheckedAt: null }).run();
    const stack = fakeStack({ quiet: true });
    runDueYouTubeChecks();
    await drain();
    runDueYouTubeChecks();
    await drain();
    expect(stack.asked).toHaveLength(1);
    expect(sources().find((row) => row.lastStatus === "quiet")!.backoffUntil).toBe("2099-01-01T00:00:00.000Z");
  });

  test("keep latest and remove watched go to Trash and do not come back", async () => {
    const { owner } = await household();
    fakeStack();
    await follow(owner, {});
    await drain();
    const [newest] = items().sort((a, b) => String(b.publishedAt).localeCompare(String(a.publishedAt)));
    const id = sources()[0]!.id;
    expect((await owner.request(`/api/plugins/video/follows/${id}`, { method: "PATCH", body: { latest_only: true } })).status).toBe(200);
    expect((await owner.request(`/api/plugins/video/follows/${id}`, { method: "PATCH", body: { auto: { keep_latest: 1 } } })).status).toBe(200);
    db.update(mediaSources).set({ lastCheckedAt: null }).run();
    runDueYouTubeChecks();
    await drain();
    expect(items().map((row) => row.externalId)).toEqual([newest!.externalId]);
    const progress = await owner.post("/api/plugins/video/progress", { media_id: items()[0]!.id, position_s: 100, duration_s: 100, reason: "ended" });
    expect(progress.status).toBe(200);
    expect((await owner.request(`/api/plugins/video/follows/${id}`, { method: "PATCH", body: { remove_watched: true, auto: { keep_latest: null, max_per_check: 1 } } })).status).toBe(200);
    db.update(mediaSources).set({ lastCheckedAt: null }).run();
    runDueYouTubeChecks();
    await drain();
    expect(items()).toHaveLength(0);
  });

  test("a child reads only stamped items of their own follow", async () => {
    const { owner, child, teen } = await household();
    fakeStack();
    await owner.post("/api/media/fetch", { url: LINK, person_id: child.id });
    await drain();
    const item = items()[0]!;
    expect(readableItem(person(child.id), item.id)).toBeNull();
    putStamp({ kind: "media_item", id: item.id }, ContentRating.parse({ level: "G", source: "given", rater: "test", rater_version: 1, rated_at: new Date().toISOString() }), "fixture");
    expect(readableItem(person(child.id), item.id)?.id).toBe(item.id);
    expect(readableItem(person(teen.id), item.id)).toBeNull();
  });
});

describe("the Videos page", () => {
  test("adults get save targets carrying the typed link; a child gets none", async () => {
    const { owner, child } = await household();
    const rows = await (await owner.post("/api/plugins/video/data/channels", { scope: "youtube-targets", q: LINK })).json() as { rows?: unknown[] } | unknown[];
    expect(JSON.stringify(rows)).toContain(LINK);
    expect(JSON.stringify(await (await child.client.post("/api/plugins/video/data/channels", { scope: "youtube-targets", q: LINK })).json())).not.toContain("Save for");
  });
});

describe("what a review found", () => {
  test("a child's source never carries a video title, and an adult's does", async () => {
    const { owner, child } = await household();
    fakeStack();
    await owner.post("/api/media/fetch", { url: LINK, person_id: child.id });
    await follow(owner, {});
    await drain();
    expect(sources().find((row) => row.ownerPersonId === child.id)!.label).toBe("Saved video");
    expect(sources().find((row) => row.kind === "channel")!.label).toBe("Fixture channel");
  });

  test("adding a channel again keeps its rules and makes no second follow", async () => {
    const { owner } = await household();
    fakeStack();
    const handle = "https://www.youtube.com/@fixture";
    await owner.post("/api/media/fetch", { url: handle, kind: "channel", auto: { keep_latest: 5 } });
    await drain();
    await owner.post("/api/media/fetch", { url: handle, kind: "channel" });
    await drain();
    expect(sources()).toHaveLength(1);
    expect(JSON.parse(sources()[0]!.auto).keep_latest).toBe(5);
  });

  test("stopping a follow sends its videos to Trash", async () => {
    const { owner } = await household();
    fakeStack();
    await follow(owner, {});
    await drain();
    expect(items()).toHaveLength(2);
    expect((await owner.request(`/api/plugins/video/follows/${sources()[0]!.id}`, { method: "DELETE" })).status).toBe(200);
    expect(items()).toHaveLength(0);
  });

  test("after a quiet answer a new link waits without asking the Stack", async () => {
    const { owner } = await household();
    const stack = fakeStack({ quiet: true });
    await follow(owner, {});
    await drain();
    const before = stack.asked.length;
    await owner.post("/api/media/fetch", { url: LINK });
    await drain();
    expect(stack.asked).toHaveLength(before);
    expect(sources().find((row) => row.kind === "link")!.lastStatus).toBe("quiet");
  });

  test("the feed path passes the length rules, and a video that is gone does not stop the others", async () => {
    const { owner } = await household();
    const stack = fakeStack({ gone: VIDEOS[0] });
    await follow(owner, { auto: { max_duration_s: 600 } });
    await drain();
    expect(stack.asked[0]).toMatchObject({ min_duration_s: 61, max_duration_s: 600 });
    expect(items().map((row) => row.externalId)).toEqual([VIDEOS[1]!]);
    expect(sources()[0]!.lastStatus).toBe("ok");
    expect(JSON.parse(sources()[0]!.archive)).toContain(VIDEOS[0]);
  });
});
