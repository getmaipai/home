import { beforeEach, expect, test } from "bun:test";
import { resetDb } from "../reset-db";
import { runDueYouTubeChecks } from "@/lib/media/youtubeSaved";
import { __setStackClientForTests } from "@/lib/stackEngine";

beforeEach(() => { resetDb(); __setStackClientForTests(null); });
test("background follow checks never request search, related or channel browse data", () => {
  const calls: string[] = [];
  __setStackClientForTests({ youtubeSearch: async () => { calls.push("search"); return { items: [] }; }, youtubeRelated: async () => { calls.push("related"); return { items: [] }; }, youtubeChannel: async () => { calls.push("channel"); return { header: {}, items: [] }; } } as never);
  runDueYouTubeChecks();
  expect(calls).toEqual([]);
});
