// The live case, replayed over the real voice route (docs/design/source-from-room-map-2026-12-31.md): a person sits straight ahead of a
// robot, a television about three meters to its right talks first after the wake word and again over the conversation. Only the
// person's lines reach the turn, because each line's source comes from the room map, the wake direction and what the robot saw.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { recordSighting, robotSourceId } from "@/lib/placeMemory";
import { __resetRoomsForTests, currentPlace } from "@/lib/placeRoom";
import { __resetSourceLabelsForTests } from "@/lib/robotSourceLabel";
import { __setStackClientForTests } from "@/lib/stackEngine";
import { resetDb } from "./reset-db";
import { PERSON, room, TV } from "./sourceRoomRig";

const NEWS = "Tonight the council voted to close the old bridge for repairs";
const SPORTS = "And in sports the home team won again in front of a full house last night";
const ASK = "what is the weather today";
const MORE = "and what about tomorrow";

beforeEach(() => {
  resetDb();
  __resetRoomsForTests();
  __setStackClientForTests({ speakerEmbedding: async () => { throw new Error("no engine in this test"); } } as never);
});
afterEach(() => __setStackClientForTests(null));

describe("a person straight ahead and a television to the right", () => {
  // With the floor closed (nobody woke the bot for these lines), a line is answered only when it calls the bot, and the television's never are.
  const NAMED = `Rivet, ${ASK}`;
  const lines: Array<[string, number]> = [[NEWS, TV], [SPORTS, TV + 0.05], [NAMED, PERSON]];

  test("inside the floor every line is answered, the television's too (accepted with the floor, 2027-01-02)", async () => {
    const open: Array<[string, number]> = [[NEWS, TV], [ASK, PERSON], [SPORTS, TV + 0.05], [MORE, PERSON + 0.05]];
    expect((await room({ hello: { woke: "wake_word", wake_rad: PERSON }, surveyed: true, lines: open })).turns).toEqual([NEWS, ASK, SPORTS, MORE]);
  });

  test("surveyed room, robot reports where the wake word was said: the television talks first and over the person, only the person is answered", async () => {
    expect((await room({ hello: { woke: "wake_word", wake_rad: PERSON }, surveyed: true, floorClosed: true, lines })).turns).toEqual([NAMED]);
  });

  test("surveyed room, older robot that does not say where the wake word was: the map alone keeps the television off the floor", async () => {
    expect((await room({ hello: { woke: "wake_word" }, surveyed: true, floorClosed: true, lines })).turns).toEqual([NAMED]);
  });

  test("the hub restarted after the survey: the room comes back from its records, and the map still keeps the television off the floor", async () => {
    // What a restart does: everything held in memory is gone, the stored place records stay.
    const restart = () => { __resetRoomsForTests(); __resetSourceLabelsForTests(); };
    expect((await room({ hello: { woke: "wake_word" }, surveyed: true, floorClosed: true, lines, setup: restart })).turns).toEqual([NAMED]);
  });

  test("room not surveyed: the wake direction still keeps the television off the floor", async () => {
    expect((await room({ hello: { woke: "wake_word", wake_rad: PERSON }, surveyed: false, floorClosed: true, lines })).turns).toEqual([NAMED]);
  });

  test("the person sits in line with the television: the wake word came from there, so their line is answered", async () => {
    expect((await room({ hello: { woke: "wake_word", wake_rad: TV }, surveyed: true, lines: [[ASK, TV]] })).turns).toEqual([ASK]);
  });

  // The live case of 2027-01-02: a person sits at a laptop the room map remembers, and the only thing on their bearing is that laptop.
  test.each(["laptop", "monitor"])("a person at a remembered %s is not the screen: their unnamed line reaches the judge, and the television's does not reach it", async (thing) => {
    const atDesk = (bot: { deviceId: string }) => {
      recordSighting(currentPlace(bot.deviceId)!.placeId, { views: [], things: [{ label: thing, class: "screen", bearing_deg: 0, source_id: robotSourceId(bot.deviceId) }] }, new Date().toISOString(), { offsetDeg: 0 });
    };
    const judged: string[] = [];
    const judge = async (ctx: { lines: Array<{ text: string }> }) => { judged.push(JSON.stringify(ctx)); return { style: "conversation" as const, could_be_for_me: "yes" as const, name_use: "to" as const }; };
    await room({ hello: {}, surveyed: true, floorClosed: true, setup: atDesk, judge, lines: [[NEWS, TV], [ASK, PERSON]] });
    // Before, both lines were set aside as the screen and the judge never ran. Now the judge hears the person's line, and only theirs.
    expect(judged.length).toBe(1);
    expect(judged[0]).toContain(ASK);
  });

  test("safety comes first: a crisis line from the television's bearing still reaches the turn", async () => {
    const crisis = "I want to kill myself and I do not know what to do about any of it anymore tonight";
    expect((await room({ hello: {}, surveyed: true, lines: [[crisis, TV]] })).turns).toEqual([crisis]);
  });
});
