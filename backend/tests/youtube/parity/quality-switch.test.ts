import { beforeEach, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { setHouseholdSettingValue } from "@/lib/settings";
import { resetDb } from "../../reset-db";
import { adultWithSavedVideo, OPEN } from "./watchSupport";

beforeEach(() => resetDb());

test("the player quality action keeps the current playhead and watch data accepts 2160p", async () => {
  const page = JSON.parse(readFileSync(new URL("../../../packages/video/pages/youtube-watch.json", import.meta.url), "utf8")) as { body: Array<{ main?: Array<Record<string, unknown>> }> };
  const player = page.body[0]!.main!.find((element) => element.type === "player") as Record<string, any>;
  expect(player.quality.action.navigate.state.t).toBe("{position_s}");
  const owner = await adultWithSavedVideo();
  setHouseholdSettingValue("youtube.max_height", "2160");
  const response = await owner.post("/api/plugins/video/data/channels", { scope: "youtube-watch", id: OPEN, height: 2160, t: 83 });
  const data = await response.json() as { height: number; position_s: number; quality_options: Array<{ value: number }> };
  expect(response.status).toBe(200);
  expect(data.height).toBe(2160);
  expect(data.position_s).toBe(83);
  expect(data.quality_options.map((option) => option.value)).toContain(2160);
});
