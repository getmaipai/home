import { beforeEach, expect, test, spyOn } from "bun:test";
import { resetDb } from "../reset-db";
import { setupVideoPeople } from "./extraHelpers";
import { cleanDescription, rewrittenVideoTitles } from "@/lib/media/youtubeExtras";
import * as llm from "@/lib/llm";

beforeEach(() => resetDb());

test("keeps the original by default, preserves DeArrow title, and cleans link spam", async () => {
  const { adult, child, video } = await setupVideoPeople();
  expect(cleanDescription("Useful line\nhttps://example.com/promo\nMore notes www.spam.org/offer")).toBe("Useful line\nMore notes");
  const spy = spyOn(llm, "complete");
  expect(await rewrittenVideoTitles({ person: adult, video, description: "https://example.com" })).toMatchObject({ title: video.title, original: video.title, description: "", rewritten: false });
  expect(await rewrittenVideoTitles({ person: child, video, dearrowTitle: "DeArrow fixture" })).toMatchObject({ title: video.title, original: video.title, rewritten: false });
  expect(spy).not.toHaveBeenCalled();
  spy.mockRestore();
});
