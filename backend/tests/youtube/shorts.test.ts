// YT-SHORTS-01: the Shorts queue, and what the no-Shorts flag removes.
import { beforeEach, describe, expect, test } from "bun:test";
import { resetDb } from "../reset-db";
import { TestClient } from "../client";
import { __setStackClientForTests } from "@/lib/stackEngine";
import { CHANNEL_ID, SHORT, enable, fakeStack, household, rows } from "./browseFixtures";
import { __resetYouTubeRelayForTests, __setYouTubeFetchForTests } from "@/routes/youtube";

beforeEach(() => { resetDb(); __setStackClientForTests(null); __resetYouTubeRelayForTests(); });

test("the queue asks for Shorts and the home page links to it", async () => {
  const { owner } = await household(); enable(); const asked = fakeStack();
  expect((await rows(owner, { scope: "youtube-links" })).map((row) => row.page)).toEqual(["youtube-shorts"]);
  expect((await rows(owner, { scope: "youtube-shorts", q: "seeds" })).map((row) => row.id)).toContain(SHORT);
  expect(asked[0]!.body.filter).toBe("short");
});

test("no-Shorts removes the link, the queue, the filter, the channel tab and every Short row", async () => {
  const { owner, me } = await household(); enable(); const asked = fakeStack();
  expect((await owner.put("/api/settings", { scope: `person:${me}`, key: "youtube.no_shorts", value: true })).status).toBe(200);
  for (const body of [{ scope: "youtube-links" }, { scope: "youtube-shorts", q: "seeds" }, { scope: "youtube-search", q: "seeds", filter: "short" }, { scope: "youtube-channel", id: CHANNEL_ID, filter: "shorts" }]) {
    expect(await rows(owner, body)).toEqual([]);
  }
  expect(asked).toEqual([]);
  expect((await rows(owner, { scope: "youtube-search", q: "seeds" })).map((row) => row.id)).not.toContain(SHORT);
});

test("a child gets no unapproved Shorts and cannot turn the flag off", async () => {
  const { child } = await household(); enable(); fakeStack();
  expect(await rows(child.client, { scope: "youtube-shorts", q: "seeds" })).toEqual([]);
  expect((await child.client.put("/api/settings", { scope: `person:${child.id}`, key: "youtube.no_shorts", value: false })).status).toBe(403);
});

test("the feed uses the bounded Home relay and starts with the selected Short", async () => {
  const { owner, child } = await household(); enable(); fakeStack();
  let sessions = 0;
  __setYouTubeFetchForTests((async (url: unknown) => Response.json({ n: String(url).endsWith("/sessions") ? ++sessions : 0, session: "short-session", expires_at: new Date(Date.now() + 60_000).toISOString(), duration: 20, tracks: [{ id: "video-track", kind: "video", mime: "video/mp4", codecs: "avc1", height: 720, bytes: 20 }] })) as unknown as typeof fetch);
  const feed = await rows(owner, { scope: "youtube-shorts-feed", id: SHORT });
  expect(feed[0]).toMatchObject({ id: SHORT, poster: `/api/media/youtube/thumb/${SHORT}`, autoplay: true });
  // Reading the feed opens no play session; the player's own fetch of one clip opens exactly one.
  expect(sessions).toBe(0);
  expect(String(feed[0]?.src)).toBe(`/api/plugins/video/video/${SHORT}/short`);
  const opened = await owner.get(String(feed[0]?.src));
  expect(opened.status).toBe(302);
  expect(opened.headers.get("location")).toContain(`/api/youtube/video/${SHORT}/signed/`);
  expect(sessions).toBe(1);
  expect((await child.client.get(`/api/plugins/video/video/${SHORT}/short`)).status).toBe(404);
  expect(await rows(child.client, { scope: "youtube-shorts-feed", id: SHORT })).toEqual([]);
});

test("a child and a teen cannot open a Short's stream by its address", async () => {
  const { owner, child } = await household(); enable(); fakeStack();
  const { id } = (await (await owner.post("/api/people", { displayName: "Nova", role: "teen", secret: "0000" })).json()) as { id: string };
  const teen = new TestClient();
  await teen.post("/api/auth/verify-secret", { personId: id, secret: "0000" });
  let sessions = 0;
  __setYouTubeFetchForTests((async () => { sessions++; return Response.json({}); }) as unknown as typeof fetch);
  for (const band of [child.client, teen]) expect((await band.get(`/api/plugins/video/video/${SHORT}/short`)).status).toBe(404);
  expect(sessions).toBe(0);
});
