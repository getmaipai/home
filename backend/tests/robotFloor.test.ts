// The floor (owner-approved design, 2027-01-02): one state per robot device that says whether a line is answered without asking who speaks.
import { beforeEach, expect, test } from "bun:test";
import { FLOOR_AFTER_WAKE_MS, FLOOR_CAP_MS, FLOOR_SECONDS, QUIET_WAKE_WAIT_S, __resetFloorsForTests, anyFloorOpen, floorFor, floorSetAsideTotal, type FloorMessage } from "@/lib/robotFloor";

let now = 1_000_000;
beforeEach(() => { now = 1_000_000; __resetFloorsForTests(() => now); });

test("closed until a wake; a wake opens it for the first line", () => {
  const floor = floorFor("rivet");
  expect(floor.isOpen()).toBe(false);
  expect(floor.message()).toEqual({ type: "floor", open: false, reason: "closed", quiet_wake_wait_s: QUIET_WAKE_WAIT_S });
  floor.wake();
  expect(floor.isOpen()).toBe(true);
  now += FLOOR_AFTER_WAKE_MS - 1;
  expect(floor.isOpen()).toBe(true);
  now += 2;
  expect(floor.isOpen()).toBe(false);
});

test("it stays open while an answer is made and played, then 12 seconds after each answer, fixed lines included", () => {
  const floor = floorFor("rivet");
  floor.wake();
  now += 2000;
  floor.lineTaken();
  now += 45_000; // a long answer, past the first window
  expect(floor.isOpen()).toBe(true);
  floor.answered();
  now += FLOOR_SECONDS * 1000 - 1;
  expect(floor.isOpen()).toBe(true);
  floor.lineTaken();
  floor.answered();
  now += FLOOR_SECONDS * 1000 - 1;
  expect(floor.isOpen()).toBe(true);
  now += 2;
  expect(floor.isOpen()).toBe(false);
});

test("it closes two minutes after the last wake even if answers keep coming, and a new wake starts the two minutes again", () => {
  const floor = floorFor("rivet");
  floor.wake();
  for (let t = 0; t < FLOOR_CAP_MS - 10_000; t += 10_000) { floor.lineTaken(); now += 10_000; floor.answered(); }
  expect(floor.isOpen()).toBe(true);
  now += 10_001;
  expect(floor.isOpen()).toBe(false);
  floor.answered();
  expect(floor.isOpen()).toBe(false);
  floor.wake();
  expect(floor.isOpen()).toBe(true);
});

test("an answer given outside the floor does not open it, and a dismissal closes it", () => {
  const floor = floorFor("rivet");
  floor.answered();
  expect(floor.isOpen()).toBe(false);
  floor.wake();
  floor.close("dismissed");
  expect(floor.isOpen()).toBe(false);
});

test("it is per device, survives a new socket, and tells every change as the wire message", () => {
  const sent: FloorMessage[] = [];
  const stop = floorFor("rivet").subscribe((message) => sent.push(message));
  floorFor("rivet").wake();
  expect(floorFor("sprout").isOpen()).toBe(false);
  expect(anyFloorOpen()).toBe(true);
  floorFor("rivet").lineTaken();
  now += 3000;
  floorFor("rivet").answered();
  floorFor("rivet").close("dismissed");
  stop();
  floorFor("rivet").wake();
  expect(sent).toEqual([
    { type: "floor", open: true, seconds: 30 },
    { type: "floor", open: true, seconds: FLOOR_SECONDS },
    { type: "floor", open: false, reason: "dismissed" },
  ]);
  expect(floorFor("rivet").message()).toMatchObject({ type: "floor", open: true, quiet_wake_wait_s: QUIET_WAKE_WAIT_S });
});

// Spoken replay, 2027-01-02: a follow-up begun ten seconds after the answer was judged as outside the floor, because its words arrived after the twelve.
test("a line begun inside the floor is taken after the quiet ran out, and opens it again; one begun after it is not", () => {
  const floor = floorFor("rivet");
  floor.wake(); floor.lineTaken(); floor.answered();
  now += FLOOR_SECONDS * 1000 + 1500; // the floor ran out a second and a half ago
  expect(floor.isOpen()).toBe(false);
  expect(floor.takes(1000)).toBe(false); // began a second ago: after it ran out
  floor.wake(); floor.lineTaken(); floor.answered();
  now += FLOOR_SECONDS * 1000 + 1500;
  expect(floor.takes(4000)).toBe(true); // began four seconds ago: inside it
  expect(floor.isOpen()).toBe(true);
  floor.lineTaken();
  expect(floor.isOpen()).toBe(true);
});

test("a dismissed floor takes no late line", () => {
  const floor = floorFor("rivet");
  floor.wake();
  now += 3000;
  floor.close("dismissed");
  now += 500;
  expect(floor.takes(2000)).toBe(false);
});

test("a line set aside inside the floor is counted", () => {
  expect(floorSetAsideTotal()).toBe(0);
  floorFor("rivet").noteSetAside("source_screen");
  expect(floorSetAsideTotal()).toBe(1);
});
