import { expect, test } from "bun:test";
import { interleaveByChannel } from "@/lib/media/youtubeBrowse";

test("Latest takes the newest of each channel in turn, then the next of each", () => {
  const list = [["a", "a3"], ["a", "a2"], ["b", "b1"], ["a", "a1"], ["c", "c1"], ["b", "b0"]].map(([sourceId, id]) => ({ sourceId: sourceId!, id: id! }));
  expect(interleaveByChannel(list).map((row) => row.id)).toEqual(["a3", "b1", "c1", "a2", "b0", "a1"]);
});
