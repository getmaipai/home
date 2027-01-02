import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import * as llm from "@/lib/llm";
import { resetDb } from "../../reset-db";
import { adultWithSavedVideo, watch } from "./watchSupport";

beforeEach(() => resetDb());
let model: ReturnType<typeof spyOn> | undefined;
afterEach(() => model?.mockRestore());

test("a video with no description chapters gets AI chapters in the watch data", async () => {
  model = spyOn(llm, "complete").mockImplementation(async () => ({ ok: true, value: { text: JSON.stringify([{ seconds: 0, title: "Start" }, { seconds: 200, title: "Middle" }, { seconds: 500, title: "End" }]), model: "fixture" } }) as never);
  const owner = await adultWithSavedVideo();
  expect((await watch(owner)).status).toBe(200);
  let data: { chapters?: Array<{ start_s: number }>; chapters_ai_made?: boolean } = {};
  for (let turn = 0; turn < 50 && !data.chapters_ai_made; turn++) {
    await Bun.sleep(20);
    data = await (await watch(owner)).json() as typeof data;
  }
  expect(data.chapters_ai_made).toBe(true);
  expect(data.chapters?.map((chapter) => chapter.start_s)).toEqual([0, 200, 500]);
});
