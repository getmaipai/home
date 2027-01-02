import { afterEach, beforeEach, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { __setStackClientForTests } from "@/lib/stackEngine";
import { resetDb } from "../../reset-db";
import { __resetYouTubeRelayForTests, __setYouTubeFetchForTests } from "@/routes/youtube";
import { adultWithSavedVideo, watch } from "./watchSupport";

beforeEach(() => { resetDb(); __resetYouTubeRelayForTests(); });
afterEach(() => { __setStackClientForTests(null); });

const session = (extra: Record<string, unknown>) => __setYouTubeFetchForTests((async () => Response.json({ session: "fixture-wait", live: false, expires_at: new Date(Date.now() + 600_000).toISOString(), duration: 60, tracks: [{ id: "v720", kind: "video", height: 720, mime: "video/mp4" }], ...extra })) as unknown as typeof fetch);
type Row = { starts_at?: number; wait_music?: boolean };

test("while the engine holds the stream the watch row says when it starts", async () => {
  const adult = await adultWithSavedVideo();
  session({ starts_in_ms: 20_000 });
  const row = await (await watch(adult)).json() as Row;
  expect(row.starts_at! - Date.now()).toBeGreaterThan(15_000);
  expect(row.starts_at! - Date.now()).toBeLessThanOrEqual(20_000);
  expect(typeof row.wait_music).toBe("boolean");
  // The card's backdrop is Home's own picture route, never an upstream address.
  expect((row as { poster?: string }).poster).toStartWith("/api/media/youtube/thumb/");
});

test("no wait, no break card", async () => {
  const adult = await adultWithSavedVideo();
  session({});
  expect(((await (await watch(adult)).json()) as Row).starts_at).toBeUndefined();
});

test("muting the waiting music is remembered", async () => {
  const adult = await adultWithSavedVideo();
  session({ starts_in_ms: 20_000 });
  const saved = await adult.post("/api/plugins/video/actions/personal-video-setting", { key: "youtube.wait_music", value: "false" });
  expect(saved.status).toBe(200);
  expect(((await (await watch(adult)).json()) as Row).wait_music).toBe(false);
});

test("the player draws the break card from those fields", () => {
  const page = JSON.parse(readFileSync(resolve(import.meta.dir, "../../../packages/video/pages/youtube-watch.json"), "utf8"));
  const main = page.body[0].main;
  expect(main.find((n: any) => n.type === "player").waiting).toEqual({ until_field: "starts_at", music_field: "wait_music", on_music: { call: { target: "/api/plugins/video/actions/personal-video-setting", args: { key: "youtube.wait_music", value: "{on}" } } } });
  expect(main.some((n: any) => n.bind?.params?.scope === "youtube-starting")).toBe(false);
});
