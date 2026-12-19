// PERCEPT-06: a verdict needs recording and snapshots off, and a walk that Frigate itself saw.
import { expect, test } from "bun:test";
import { judgeFrigate } from "./frigateEvents";

const off = { record: { enabled: false }, snapshots: { enabled: false } };

test("no verdict while recording is on or when nobody was seen", () => {
  expect(judgeFrigate({ record: { enabled: true }, snapshots: { enabled: false } }, 3, 3).verdict).toBeNull();
  expect(judgeFrigate(off, 0, 0).verdict).toBeNull();
});

test("a sensor that turned on counts as seen, since Frigate stores no event with clips and snapshots off", () => {
  expect(judgeFrigate(off, 0, 3).verdict).toStartWith("yes");
});

test("a seen walk answers yes or no", () => {
  expect(judgeFrigate(off, 2, 4).verdict).toStartWith("yes");
  expect(judgeFrigate(off, 2, 0).verdict).toStartWith("no");
});
