import { afterEach, beforeEach, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { __setStackClientForTests } from "@/lib/stackEngine";
import { resetDb } from "../../reset-db";
import { __resetYouTubeRelayForTests, __setYouTubeFetchForTests } from "@/routes/youtube";
import { OPEN, adultWithSavedVideo } from "./watchSupport";

beforeEach(() => { resetDb(); __resetYouTubeRelayForTests(); });
afterEach(() => { __setStackClientForTests(null); });

const session = (extra: Record<string, unknown>) => __setYouTubeFetchForTests((async () => Response.json({ session: "fixture-wait", live: false, expires_at: new Date(Date.now() + 600_000).toISOString(), duration: 60, tracks: [{ id: "v720", kind: "video", height: 720, mime: "video/mp4" }], ...extra })) as unknown as typeof fetch);
const rows = async (client: Awaited<ReturnType<typeof adultWithSavedVideo>>) => (await (await client.post("/api/plugins/video/data/channels", { scope: "youtube-starting", id: OPEN })).json()) as unknown[];

test("while the engine is holding the stream the watch page says it is starting", async () => {
  const adult = await adultWithSavedVideo();
  session({ starts_in_ms: 20_000 });
  expect(await rows(adult)).toMatchObject([{ id: "starting", title: "Starting in a few seconds", state: "starting" }]);
});

test("no wait, no line", async () => {
  const adult = await adultWithSavedVideo();
  session({});
  expect(await rows(adult)).toEqual([]);
});

test("the watch page polls that line until it goes", () => {
  const page = readFileSync(resolve(import.meta.dir, "../../../packages/video/pages/youtube-watch.json"), "utf8");
  const node = JSON.parse(page).body[0].main.find((n: any) => n.bind?.params?.scope === "youtube-starting");
  expect(node).toMatchObject({ type: "media_shelf", hide_when_empty: true, poll_while: { field: "state", values: ["starting"] } });
});
