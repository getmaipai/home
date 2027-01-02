import { beforeEach, expect, test } from "bun:test";
import { resetDb } from "../../reset-db";
import { setupVideoPeople } from "../extraHelpers";
import { setYouTubeChoice } from "@/lib/media/youtubeBrowse";
import { youtubeSkipRanges } from "@/lib/media/youtubeExtras";

beforeEach(() => resetDb());

test("each YouTube skip category honors off and skip", async () => {
  const { adult } = await setupVideoPeople();
  const segments = ["ad", "sponsor", "bumper", "selfpromo", "intro", "outro", "recap", "filler", "interaction", "preview"].map((kind) => ({ id: kind, kind, startSec: 1, endSec: 3 }));
  for (const kind of segments.map((segment) => segment.kind)) {
    for (const mode of ["off", "skip"] as const) {
      setYouTubeChoice(adult.id, `youtube.skip.${kind}`, mode);
      expect(youtubeSkipRanges(adult.id, [segments.find((segment) => segment.kind === kind)!]).length).toBe(mode === "skip" ? 1 : 0);
    }
  }
});

test("a child cannot write personal skip settings", async () => {
  const { child } = await setupVideoPeople();
  const client = new (await import("../../client")).TestClient();
  expect((await client.post("/api/auth/verify-secret", { personId: child.id, secret: "0000" })).status).toBe(200);
  expect((await client.post("/api/plugins/video/actions/personal-video-setting", { key: "youtube.skip.ad", value: "off" })).status).toBe(403);
});

test("the personal settings rows read as plain words", async () => {
  const { adult } = await setupVideoPeople();
  const client = new (await import("../../client")).TestClient();
  expect((await client.post("/api/auth/verify-secret", { personId: adult.id, secret: "0000" })).status).toBe(200);
  const rows = await (await client.post("/api/plugins/video/data/channels", { scope: "youtube-personal-settings" })).json() as Array<{ title: string; value: string }>;
  expect(rows.map((row) => row.title)).toContain("Self-promotion");
  for (const row of rows) expect(`${row.title} ${row.value}`).not.toMatch(/selfpromo|segments|unavailable|Current:/i);
});
