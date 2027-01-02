import { afterEach, expect, test } from "bun:test";
import { model, reset, station, tracks } from "./aistationSupport";

afterEach(reset);
const titles = (rows: Array<{ title: string }>) => rows.map((row) => row.title);

test("the second model pass drops the songs it numbers", async () => {
  model({ drop: [2] });
  const made = await station(() => ({ items: tracks() }));
  expect(titles(made.saved().tracks)).not.toContain("Fixture song 2");
  expect(made.saved().tracks).toHaveLength(23);
});

test("an answer that would empty the station is ignored", async () => {
  model({ drop: Array.from({ length: 24 }, (_, index) => index + 1) });
  const made = await station(() => ({ items: tracks() }));
  expect(made.saved().tracks).toHaveLength(24);
});
