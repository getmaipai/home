import { afterEach, expect, test } from "bun:test";
import { song } from "./musicSupport";
import { model, reset, station, tracks } from "./aistationSupport";

afterEach(reset);

test("a short station is filled from the model's songs, each matched by one search, eight at most", async () => {
  model({ songs: Array.from({ length: 12 }, (_, index) => ({ artist: "Fixture Artist", title: `Gap tune ${index + 1}` })) });
  const made = await station((query) => {
    const gap = /Gap tune \d+/.exec(query)?.[0];
    return { items: gap ? [{ ...song("z", gap), id: `fixgap${gap.split(" ")[2]!.padStart(5, "0")}` }] : tracks(6) };
  });
  expect(made.asked.filter((query) => query.includes("Gap tune")).length).toBeGreaterThan(0);
  expect(made.asked.filter((query) => query.includes("Gap tune")).length).toBeLessThanOrEqual(8);
  expect(made.saved().tracks.some((row) => row.title.startsWith("Gap tune"))).toBe(true);
});
