import { beforeEach, expect, test } from "bun:test";
import { resetDb } from "../reset-db";
import { setupVideoPeople } from "./extraHelpers";
import { parseDescriptionChapters, validChapters, videoChapters } from "@/lib/media/youtubeExtras";
import * as llm from "@/lib/llm";
import { spyOn } from "bun:test";

beforeEach(() => resetDb());

test("description chapters start at zero and stay ascending and within duration", () => {
  const chapters = parseDescriptionChapters("0:00 Intro\n1:10 First\n2:25 Next\n4:00 Finish", 300);
  expect(chapters.map((x) => x.seconds)).toEqual([0, 70, 145, 240]);
  expect(parseDescriptionChapters("0:00 Intro\n1:00 A\n0:50 B", 240)).toEqual([]);
});

test("rejects malformed AI seconds, and a child gets no chapters from an unapproved video", async () => {
  expect(validChapters([{ seconds: -1, title: "bad" }, { seconds: 2, title: "b" }, { seconds: 3, title: "c" }], 30)).toBe(false);
  expect(validChapters([{ seconds: 0, title: "a" }, { seconds: 2.2, title: "b" }, { seconds: 3, title: "c" }], 30)).toBe(false);
  expect(validChapters([{ seconds: 0, title: "a" }, { seconds: 2, title: "b" }, { seconds: 30, title: "c" }], 30)).toBe(false);
  expect(validChapters([{ seconds: 0, title: "a" }, { seconds: 3, title: "b" }, { seconds: 2, title: "c" }], 30)).toBe(false);
  const { child, video } = await setupVideoPeople();
  const spy = spyOn(llm, "complete");
  expect(await videoChapters({ person: child, video, description: "0:00 A\n1:00 B\n2:00 C", duration: 180 })).toEqual({ chapters: [], ai_made: false });
  expect(spy).not.toHaveBeenCalled(); spy.mockRestore();
});
