import { beforeEach, expect, test, spyOn } from "bun:test";
import { resetDb } from "../../reset-db";
import { setupVideoPeople } from "../../youtube/extraHelpers";
import { fillerSegments, rememberSegments, knownSegments, __resetFillerForTests } from "@/lib/media/insights/filler";
import { setYouTubeChoice } from "@/lib/media/youtubeBrowse";
import * as llm from "@/lib/llm";

beforeEach(() => { resetDb(); __resetFillerForTests(); });

const source = { title: "T", duration: 600, cues: [{ start_s: 0, end_s: 30, text: "Subscribe please." }] };
const reply = () => spyOn(llm, "complete").mockImplementation(async () => ({ ok: true, value: { text: JSON.stringify({ ranges: [{ start_s: 0, end_s: 30 }] }), model: "fixture" } }) as never);

test("off by default: no model call and no segments", async () => {
  const { adult } = await setupVideoPeople();
  const model = reply();
  expect(await fillerSegments(adult, source)).toEqual([]);
  expect(model).not.toHaveBeenCalled();
  model.mockRestore();
});

test("opted in: model filler ranges come back as skip segments of kind filler", async () => {
  const { adult } = await setupVideoPeople();
  setYouTubeChoice(adult.id, "media.filler.ai", true);
  const model = reply();
  expect(await fillerSegments(adult, source)).toEqual([{ id: "ai-filler-0", kind: "filler", startSec: 0, endSec: 30 }]);
  model.mockRestore();
});

test("already fetched sponsor segments are remembered for the promotion check", () => {
  expect(knownSegments("youtube:x")).toEqual([]);
  rememberSegments("youtube:x", [{ kind: "sponsor", startSec: 1, endSec: 20 }]);
  expect(knownSegments("youtube:x")).toEqual([{ kind: "sponsor", start_s: 1, end_s: 20 }]);
});
