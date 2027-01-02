// VIDEO-SOURCES-01: the source registry, the household switches, each person's include or exclude, the chips and the Family creator.
// Everything reads a fixture library; the outside sources have no adapter, so nothing here can reach a service.
import { beforeEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { mediaItems } from "@/db/schema";
import { TestClient } from "./client";
import { resetDb } from "./reset-db";
import { scanRoot } from "@/lib/media/scan";
import { buildMediaTree } from "./support/mediaTree";
import { FAMILY_CREATOR, VIDEO_SOURCES, sourceOn } from "@/lib/videos/sources";
import { isLiveVideoName } from "@/lib/liveVideoHosts";

beforeEach(() => { resetDb(); });

type Row = Record<string, any>;
const pkg = join(import.meta.dir, "..", "packages", "video");

async function house() {
  const owner = new TestClient();
  await owner.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  const make = async (displayName: string, role: string, birthdate?: string) => {
    const made = await owner.post("/api/people", { displayName, role, secret: "0000", ...(birthdate ? { birthdate } : {}) });
    const created = (await made.json()) as { id: string };
    const client = new TestClient();
    await client.post("/api/auth/verify-secret", { personId: created.id, secret: "0000" });
    return client;
  };
  const adult = await make("Marlow", "adult");
  const child = await make("Sprout", "child", "2018-03-01");
  const added = await owner.post("/api/media/sources", { label: "videos", path: buildMediaTree().videos, kinds: ["video"] });
  await scanRoot(((await added.json()) as { source: { id: string } }).source.id, { prober: null, pruneGraceMs: 0 });
  const data = async (client: TestClient, id: string, body: Record<string, unknown> = {}) => (await client.post(`/api/plugins/video/data/${id}`, body)).json() as Promise<any>;
  const library = await data(owner, "library") as Row[];
  // One library row stands for a saved YouTube video.
  const saved = library[0]!.id as string;
  db.update(mediaItems).set({ external: JSON.stringify({ extractor: "youtube", id: "abcdefghijk", url: "https://www.youtube.com/watch?v=abcdefghijk", channel_id: null, channel_name: "Fixture channel", published_at: null }), externalId: "abcdefghijk" }).where(eq(mediaItems.id, saved)).run();
  const ids = async (client: TestClient, body: Record<string, unknown> = {}) => (await data(client, "library", body) as Row[]).map((row) => row.id as string);
  const act = (client: TestClient, name: string, body: Record<string, unknown>) => client.post(`/api/plugins/video/actions/${name}`, body);
  return { owner, adult, child, data, ids, act, saved, all: library.length };
}

const feed = { feed: "home" };

describe("the registry", () => {
  test("only Family and YouTube can be switched; no entry names a host", () => {
    expect(VIDEO_SOURCES.filter((s) => s.switchable).map((s) => s.id)).toEqual(["family", "youtube"]);
    for (const source of VIDEO_SOURCES.filter((s) => !s.switchable)) expect(sourceOn(source.id)).toBe(false);
    for (const source of VIDEO_SOURCES) expect(isLiveVideoName(source.id)).toBe(false);
  });

  test("a locked source cannot be turned on, and only an owner or admin switches one", async () => {
    const { owner, adult, child, act, data } = await house();
    for (const source of VIDEO_SOURCES.filter((s) => !s.switchable)) {
      expect((await act(owner, "video-source-house", { id: source.id, on: true })).status).toBe(409);
      expect((await act(owner, "video-source", { id: source.id, on: true })).status).toBe(400);
    }
    for (const who of [adult, child]) {
      expect((await act(who, "video-source-house", { id: "family", on: false })).status).toBe(403);
      expect(await data(who, "channels", { scope: "video-sources-house" })).toEqual([]);
      expect(await data(who, "channels", { scope: "video-sources-locked" })).toEqual([]);
    }
    expect((await data(owner, "channels", { scope: "video-sources-locked" }) as Row[]).length).toBe(8);
    expect(sourceOn("family")).toBe(true);
  });
});

describe("the feed", () => {
  test("a person leaves a source out of their own feed only, and the Library keeps everything", async () => {
    const { owner, adult, ids, act, saved, all } = await house();
    expect((await ids(adult, feed)).length).toBe(all);
    expect((await act(adult, "video-source", { id: "family", on: "false" })).status).toBe(200);
    expect(await ids(adult, feed)).toEqual([saved]);
    expect((await ids(adult)).length).toBe(all);
    expect((await ids(owner, feed)).length).toBe(all);
    await act(adult, "video-source", { id: "family", on: true });
    await act(adult, "video-source", { id: "youtube", on: false });
    expect(await ids(adult, feed)).not.toContain(saved);
    expect((await ids(adult, feed)).length).toBe(all - 1);
  });

  test("a narrowed shelf fills up to its limit past the rows left out", async () => {
    const { adult, data, act, saved } = await house();
    await act(adult, "video-source", { id: "family", on: false });
    expect((await data(adult, "recent", { ...feed, limit: 1 }) as Row[]).map((row) => row.id)).toEqual([saved]);
  });

  test("a chip narrows to one source, and the household can leave Family out", async () => {
    const { owner, adult, data, ids, act, saved, all } = await house();
    expect(await ids(adult, { ...feed, source: "youtube" })).toEqual([saved]);
    expect((await ids(adult, { ...feed, source: "family" })).length).toBe(all - 1);
    expect((await ids(adult, { ...feed, source: "all" })).length).toBe(all);
    expect((await data(adult, "channels", { scope: "source-chips" })).rows.map((r: Row) => r.id)).toEqual(["family", "youtube"]);
    expect((await act(owner, "video-source-house", { id: "family", on: false })).status).toBe(200);
    expect(await ids(adult, feed)).toEqual([saved]);
    expect((await data(adult, "channels", { scope: "source-chips" })).rows.map((r: Row) => r.id)).toEqual(["youtube"]);
    expect(await data(adult, "channels", { scope: "strip" }) as Row[]).not.toContainEqual(expect.objectContaining({ id: FAMILY_CREATOR }));
  });

  test("Family is a creator, and a child sees only what they could already see", async () => {
    const { owner, child, data, ids, saved } = await house();
    const strip = await data(owner, "channels", { scope: "strip" }) as Row[];
    expect(strip[0]).toMatchObject({ id: FAMILY_CREATOR, title: "Family" });
    const family = await ids(owner, { channel: FAMILY_CREATOR });
    expect(family.length).toBeGreaterThan(0);
    expect(family).not.toContain(saved);
    const theirs = await ids(child);
    for (const id of await ids(child, { channel: FAMILY_CREATOR })) expect(theirs).toContain(id);
    for (const id of await ids(child, { ...feed, source: "family" })) expect(theirs).toContain(id);
    // A video marked for adults never reaches the child through the creator or a chip.
    const hidden = family[0]!;
    db.update(mediaItems).set({ bandOk: "adult" }).where(eq(mediaItems.id, hidden)).run();
    for (const body of [{ channel: FAMILY_CREATOR }, { ...feed, source: "family" }, feed]) expect(await ids(child, body)).not.toContain(hidden);
  });

  test("the home page's own lists ask for the feed", () => {
    const page = JSON.parse(readFileSync(join(pkg, "pages", "index.json"), "utf8"));
    for (const node of page.body as Row[]) {
      if (node.type === "media_shelf" && !["strip", "youtube-shorts"].includes(node.bind.params?.scope)) expect(node.bind.params).toMatchObject({ feed: "home", source: "$state.vsource" });
    }
  });
});
