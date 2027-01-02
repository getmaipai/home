import { beforeEach, expect, test, spyOn } from "bun:test";
import { resetDb } from "../../reset-db";
import { setupVideoPeople } from "../../youtube/extraHelpers";
import { cleanItemText, splitCaption, __resetTextCleanupForTests } from "@/lib/media/insights/textCleanup";
import * as llm from "@/lib/llm";

beforeEach(() => { resetDb(); __resetTextCleanupForTests(); });

const caption = "Wait for it 😱 the seeds finally came up! @bruno_garden #gardening #SeedTok #gardening https://example.com/x";

test("splitCaption pulls out tags and mentions and leaves the words", () => {
  expect(splitCaption(caption)).toEqual({ text: "Wait for it 😱 the seeds finally came up!", hashtags: ["gardening", "seedtok"], mentions: ["bruno_garden"] });
  expect(splitCaption("😱🔥🔥 #fyp")).toEqual({ text: "😱🔥🔥", hashtags: ["fyp"], mentions: [] });
});

test("a caption-only item gets a short title, its description and tags, and keeps the original", async () => {
  const { adult } = await setupVideoPeople();
  const model = spyOn(llm, "complete").mockImplementation(async () => ({ ok: true, value: { text: JSON.stringify({ title: "Seeds finally sprouting" }), model: "fixture" } }) as never);
  const out = await cleanItemText(adult, { source: "tiktok", id: "1", caption });
  expect(out.title).toBe("Seeds finally sprouting");
  expect(out.description).toBe("Wait for it 😱 the seeds finally came up!");
  expect(out.hashtags).toEqual(["gardening", "seedtok"]);
  expect(out.mentions).toEqual(["bruno_garden"]);
  expect(out.original).toEqual({ title: "", description: caption });
  model.mockRestore();
});

test("empty and emoji-only captions make no model call", async () => {
  const { adult } = await setupVideoPeople();
  const model = spyOn(llm, "complete");
  expect((await cleanItemText(adult, { source: "tiktok", id: "2", caption: "   " })).title).toBe("");
  const emoji = await cleanItemText(adult, { source: "tiktok", id: "3", caption: "😱🔥 #fyp" });
  expect(emoji.title).toBe("#fyp");
  expect(emoji.rewritten).toBe(false);
  expect(model).not.toHaveBeenCalled();
  model.mockRestore();
});

test("a failed model falls back to the first sentence", async () => {
  const { adult } = await setupVideoPeople();
  const model = spyOn(llm, "complete").mockImplementation(async () => ({ ok: false }) as never);
  expect((await cleanItemText(adult, { source: "tiktok", id: "4", caption: "We planted beans. Then it rained all week." })).title).toBe("We planted beans.");
  model.mockRestore();
});
