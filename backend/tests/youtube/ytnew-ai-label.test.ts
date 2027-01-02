import { beforeEach, expect, test } from "bun:test";
import { Hono } from "hono";
import { resetDb } from "../reset-db";
import { TestClient } from "../client";
import { db } from "@/db";
import { people, mediaSources } from "@/db/schema";
import { getHouseholdSettingValue, setHouseholdSettingValue } from "@/lib/settings";
import { __setStackClientForTests } from "@/lib/stackEngine";
import { filterWebVideos, webVideoGuard, type WebVideo, type WebVideoEnv } from "@/lib/media/webWatch";

beforeEach(() => { resetDb(); __setStackClientForTests(null); });

test("minors require a readable altered verdict; adults and an off setting are allowed", async () => {
  const owner = new TestClient();
  await owner.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  const add = async (name: string, role: string) => {
    const { id } = await (await owner.post("/api/people", { displayName: name, role, secret: "0000" })).json() as { id: string };
    return db.select().from(people).where((await import("drizzle-orm")).eq(people.id, id)).get()!;
  };
  const child = await add("Pippa", "child"), teen = await add("Nova", "teen"), adult = await add("Robin", "adult");
  const channel = "UCabcdefghijabcdefghij12";
  db.insert(mediaSources).values({ id: "msrc-alteredtest1", kind: "channel", scope: "household", label: "Fixture", url: `https://www.youtube.com/channel/${channel}`, visibleTo: JSON.stringify([child.id, teen.id, adult.id]), createdAt: new Date().toISOString(), hlc: "1:0:aaaaaa", provenance: "test" }).run();
  setHouseholdSettingValue("youtube.enabled", true);
  setHouseholdSettingValue("youtube.restriction", "unfiltered");
  const video: WebVideo = { videoId: "aaaaaaaaaaa", channelId: channel, title: "Fixture video", rating: { level: "G", source: "worked_out", rater: "fixture", rater_version: 1, rated_at: "2027-01-01T00:00:00.000Z" } as never };
  let verdict: boolean | undefined = true, calls = 0;
  __setStackClientForTests({ youtubeRelated: async () => { calls++; return { items: [], ...(verdict === undefined ? {} : { altered: verdict }) }; } } as never);
  const appFor = (person: typeof child) => {
    const app = new Hono<WebVideoEnv>();
    app.use("*", async (c, next) => { c.set("person", person as never); await next(); });
    app.get("/:videoId", webVideoGuard((id) => ({ ...video, videoId: id }), "audio"), (c) => c.text("ok"));
    return app;
  };
  expect((await appFor(child).request("/aaaaaaaaaaa")).status).toBe(404);
  expect((await appFor(teen).request("/aaaaaaaaaaa")).status).toBe(404);
  expect(calls).toBe(1);
  verdict = undefined;
  expect((await appFor(child).request("/bbbbbbbbbbb")).status).toBe(404);
  expect((await appFor(adult).request("/ccccccccccc")).status).toBe(200);
  expect(calls).toBe(2);
  expect(filterWebVideos({ person: child }, [{ ...video, altered: true }])).toHaveLength(0);
  expect(setHouseholdSettingValue("youtube.hide_altered_for_minors", false).ok).toBe(true);
  expect(getHouseholdSettingValue("youtube.hide_altered_for_minors")).toBe(false);
  expect(filterWebVideos({ person: child }, [{ ...video, altered: true }])).toHaveLength(1);
  expect((await appFor(child).request("/ddddddddddd")).status).toBe(200);
});
