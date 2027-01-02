// The floor on the real two-way session, the real deps and the real addressed gate (owner-approved design, 2027-01-02): after a wake no
// who-is-speaking rule refuses a line; the floor closes 12 seconds after the last answer and two minutes after the last wake. The small
// judge model is unavailable here, so outside the floor only the rules can answer a line.
import { afterEach, expect, test } from "bun:test";
import { makeRig, type Rig } from "@/lib/duplexSpokenRig";
import { FLOOR_CAP_MS, FLOOR_SECONDS, __resetFloorsForTests, floorFor, floorSetAsideTotal, type FloorMessage } from "@/lib/robotFloor";
import { room, TV } from "./sourceRoomRig";
import { resetDb } from "./reset-db";
import { __resetRoomsForTests } from "@/lib/placeRoom";
import { setValue } from "@/lib/settings";
import { __setStackClientForTests } from "@/lib/stackEngine";
import type { PersonRow } from "@/types";

let skewMs = 0;
let rig: Rig | null = null;
/** A rig whose floor runs on a clock the test can move forward. */
/** The older follow-up rule (outside the floor, unchanged) runs on the wall clock, which a test cannot move: it is switched off here, so a
 * line answered after the floor closed can only have been answered by the floor. The floor keeps its twelve seconds either way. */
const start = (): Rig => {
  rig = makeRig({ reply: "Done." }); skewMs = 0; __resetFloorsForTests(() => Date.now() + skewMs);
  expect(setValue({ id: "person-marlow", role: "owner", displayName: "Marlow" } as PersonRow, `device:${rig.device}`, "robot.follow_up.seconds", 0).ok).toBe(true);
  return rig;
};
const later = (seconds: number): void => { skewMs += seconds * 1000; };
afterEach(() => { rig?.close(); rig = null; __resetFloorsForTests(); });

const LONG = "so then she told me that the whole meeting had been moved again to some other day";

test("after the name: a command, a follow-up with no name, a long remark and a misheard name are all answered, and nothing is set aside", async () => {
  const r = start();
  expect((await r.say("Hey Rivet, turn on the fan"))?.outcome).toBe("answered");
  expect(floorFor(r.device).isOpen()).toBe(true);
  later(10); // ten seconds after the answer, inside the twelve
  expect((await r.say("and turn it back off"))?.outcome).toBe("answered");
  expect((await r.say(LONG))?.outcome).toBe("answered");
  expect((await r.say("hey Richie what time is it"))?.outcome).toBe("answered");
  expect(floorSetAsideTotal()).toBe(0);
}, 60_000);

test("twelve seconds after the last answer the floor is closed, and a line with no name is not answered", async () => {
  const r = start();
  expect((await r.say("Hey Rivet, turn on the fan"))?.outcome).toBe("answered");
  const told: FloorMessage[] = [];
  floorFor(r.device).subscribe((message) => told.push(message));
  later(FLOOR_SECONDS + 1);
  await new Promise((resolve) => setTimeout(resolve, 30)); // the floor's own timer closes it and tells the robot why
  expect(floorFor(r.device).isOpen()).toBe(false);
  expect((await r.say(LONG))?.outcome).toBe("dropped-not-addressed"); // answered inside the floor (first test), by no rule outside it
  expect(floorSetAsideTotal()).toBe(0); // set aside outside the floor: not counted
  // The name opens it again.
  expect((await r.say("Rivet, turn it back off"))?.outcome).toBe("answered");
  expect((await r.say("and the light too"))?.outcome).toBe("answered");
}, 60_000);

test("two minutes after the last wake the floor closes even though every line was answered, and the name starts it again", async () => {
  const r = start();
  expect((await r.say("Hey Rivet, turn on the fan"))?.outcome).toBe("answered");
  for (let spent = 0; spent + 10 < FLOOR_CAP_MS / 1000; spent += 10) { later(10); expect((await r.say("and what about the next one"))?.outcome).toBe("answered"); }
  later(10);
  expect(floorFor(r.device).isOpen()).toBe(false);
  // A long remark is answered inside the floor (first test) and by no rule outside it.
  expect((await r.say(LONG))?.outcome).toBe("dropped-not-addressed");
  expect((await r.say("Rivet, one more"))?.outcome).toBe("answered");
  expect((await r.say(LONG))?.outcome).toBe("answered");
}, 120_000);

// Spoken replay, 2027-01-02: "Hey Reachy." was answered with a greeting, and the request said next was lost under it.
test("the wake phrase alone opens the floor and gets no spoken answer; the request that follows is answered", async () => {
  const r = start();
  const called = await r.say("Hey Rivet.");
  expect(called?.outcome).toBe("dropped-not-addressed");
  expect(floorFor(r.device).isOpen()).toBe(true);
  expect(floorSetAsideTotal()).toBe(0);
  expect((await r.say("what is two plus two"))?.outcome).toBe("answered");
}, 60_000);

// Spoken replay, 2027-01-02 (b571c318ea): a follow-up begun ten seconds after the answer was taken by the floor and then not answered.
test("a follow-up begun inside the twelve seconds and ended after them is answered", async () => {
  const r = start();
  expect((await r.say("Hey Rivet, what is two plus two"))?.outcome).toBe("answered");
  later(FLOOR_SECONDS + 0.3);
  await new Promise((resolve) => setTimeout(resolve, 30)); // the floor's own timer closes it
  expect(floorFor(r.device).isOpen()).toBe(false);
  const slow = [[{ type: "speechStart" as const }], ...Array.from({ length: 45 }, () => []), [{ type: "speechEnd" as const }, { type: "final" as const, text: "and what is three plus three" }]];
  const record = await r.say("and what is three plus three", { events: slow, gapS: 10 });
  expect(record?.outcome).toBe("answered");
}, 60_000);

// Spoken replay, 2027-01-02 (b571c318ea): inside the floor, fragments of a television were answered one after another.
test("inside the floor a line that held only a television's speech is set aside; the person's next line is answered", async () => {
  const r = start();
  expect((await r.say("Hey Rivet, what is two plus two"))?.outcome).toBe("answered");
  const tv = "two weeks ahead of schedule";
  const fragment = await r.say(tv, { events: [[{ type: "speechStart" }], [{ type: "speechEnd" }, { type: "final", text: tv, backgroundOnly: true }]] });
  expect(`${fragment?.outcome}:${fragment?.reason}`).toBe("dropped-not-addressed:floor_background");
  expect(floorSetAsideTotal()).toBe(1);
  expect((await r.say("and what is three plus three"))?.outcome).toBe("answered");
}, 60_000);

// Spoken replay, 2027-01-02 (678c4e8924): the line open when the wake came was a cut television sentence; it was answered over the request.
test("a line that was being said when the wake came and ended right after it gets no answer; the request that follows does", async () => {
  const r = start();
  floorFor(r.device).robotWoke(); // the robot's detector heard the call in the middle of this line
  const cut = "the new bridge will open too";
  const slow = [[{ type: "speechStart" as const }], ...Array.from({ length: 50 }, () => []), [{ type: "speechEnd" as const }, { type: "final" as const, text: cut }]];
  const call = await r.say(cut, { events: slow });
  expect(`${call?.outcome}:${call?.reason}`).toBe("dropped-not-addressed:wake_only");
  expect(floorFor(r.device).isOpen()).toBe(true);
  expect(floorSetAsideTotal()).toBe(0);
  expect((await r.say("what is two plus two"))?.outcome).toBe("answered");
}, 60_000);

test("a dismissal closes the floor, and the next line with no name is not answered", async () => {
  const r = start();
  expect((await r.say("Hey Rivet, turn on the fan"))?.outcome).toBe("answered");
  await r.say("never mind");
  expect(floorFor(r.device).isOpen()).toBe(false);
  expect((await r.say(LONG))?.outcome).toBe("dropped-not-addressed"); // answered inside the floor (first test), by no rule outside it
}, 60_000);

test("over the socket: the robot is told the floor's state at the start, on a wake in the middle of a session, and a line from the television's direction with no face is answered", async () => {
  resetDb(); __resetRoomsForTests();
  __setStackClientForTests({ speakerEmbedding: async () => { throw new Error("no engine in this test"); } } as never);
  try {
    const { turns, sent } = await room({ hello: { woke: "wake_word" }, surveyed: true, lines: [["what is the weather today", TV]] });
    expect(turns).toEqual(["what is the weather today"]);
    const floor = sent.filter((m): m is string => typeof m === "string" && m.includes('"type":"floor"')).map((m) => JSON.parse(m) as FloorMessage);
    expect(floor[0]).toEqual({ type: "floor", open: false, reason: "closed", quiet_wake_wait_s: 10 }); // the state when the session began
    expect(floor[1]).toEqual({ type: "floor", open: true, seconds: 30 }); // the wake
    expect(floor.slice(2).some((m) => m.open === true && m.seconds >= FLOOR_SECONDS && m.seconds <= FLOOR_SECONDS + 8)).toBe(true); // renewed by the answer: twelve seconds after it ends
  } finally { __setStackClientForTests(null); }
}, 60_000);
