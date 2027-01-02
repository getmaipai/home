import { afterEach, beforeEach, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { __setStackClientForTests } from "@/lib/stackEngine";
import { resetDb } from "../../reset-db";
import { __resetYouTubeRelayForTests } from "@/routes/youtube";
import { OPEN, adultWithSavedVideo, watch } from "./watchSupport";

beforeEach(() => { resetDb(); __resetYouTubeRelayForTests(); });
afterEach(() => { __setStackClientForTests(null); });

test("an adult gets a download address and the original page", async () => {
  const adult = await adultWithSavedVideo();
  const row = await (await watch(adult)).json() as { download_url?: string; original_url?: string };
  expect(row.download_url).toBe(`/api/plugins/video/video/${OPEN}/export?quality=720`);
  expect(row.original_url).toBe(`https://www.youtube.com/watch?v=${OPEN}`);
});

test("the download address is not open to a link from another site", async () => {
  const adult = await adultWithSavedVideo();
  const reply = await adult.get(`/api/plugins/video/video/${OPEN}/export?quality=720`, { "sec-fetch-site": "cross-site" });
  expect(reply.status).toBe(403);
});

test("the watch page offers both only when the row carries them, and moves to picture in picture", () => {
  const page = JSON.parse(readFileSync(resolve(import.meta.dir, "../../../packages/video/pages/youtube-watch.json"), "utf8"));
  const player = page.body[0].main.find((n: any) => n.type === "player");
  expect(player.auto_pip).toBe(true);
  const button = (label: string) => player.actions.find((a: any) => a.label === label);
  expect(button("Download")).toMatchObject({ when_field: "download_url", action: { download: { url_field: "download_url" } } });
  expect(button("Open original")).toMatchObject({ when_field: "original_url", action: { open_url: { url_field: "original_url" } } });
  expect(button("Save to Music")).toMatchObject({ action: { call: { target: "/api/plugins/video/youtube-music-save/{id}" } } });
  expect(page.body[0].main.some((n: any) => n.type === "action_bar")).toBe(false);
});
