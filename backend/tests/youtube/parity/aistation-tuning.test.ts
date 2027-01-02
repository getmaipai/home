import { afterEach, expect, test } from "bun:test";
import { model, reset, station, tracks } from "./aistationSupport";

afterEach(reset);

test("a station keeps a few short tuning-in lines from the model", async () => {
  model({ lines: ["Welcome to the station", "Settle in", "Here we go", "One too many"] });
  const made = await station(() => ({ items: tracks() }));
  expect(made.saved().tuning).toEqual(["Welcome to the station", "Settle in", "Here we go"]);
});
