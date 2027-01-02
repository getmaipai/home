// The busy-room switch (docs/design/voice-separation-2027-01-01.md, "When it runs"): one strong sign or two weaker
// signs switch separation on for a bot, it stays on about five minutes, a real second voice keeps it on longer and an
// empty second stream switches it off sooner. Pure and per bot; nothing here is written anywhere.
import { beforeEach, describe, expect, test } from "bun:test";
import { __resetBusyRoomsForTests, busyRoomFor, type RoomSigns } from "../src/lib/busyRoom";
import { BUSY_ROOM } from "../src/lib/busyRoomThresholds";

const quiet: RoomSigns = { talkShare: 0.05, talkThroughWake: false, directions: 1, screenSound: false, backgroundDbfs: -70 };
const T0 = 1_000_000;

beforeEach(() => __resetBusyRoomsForTests());

describe("busy-room switch", () => {
  test("a quiet room is off, and a bot never heard from is off", () => {
    expect(busyRoomFor("bot-a").state(T0)).toEqual({ on: false, reason: "quiet" });
    busyRoomFor("bot-a").note(quiet, T0);
    expect(busyRoomFor("bot-a").state(T0)).toEqual({ on: false, reason: "quiet" });
  });

  test("talk share above the strong threshold switches it on", () => {
    busyRoomFor("bot-a").note({ ...quiet, talkShare: BUSY_ROOM.TALK_SHARE_STRONG + 0.01 }, T0);
    expect(busyRoomFor("bot-a").state(T0)).toEqual({ on: true, reason: "talk_share" });
  });

  test("talk share exactly at the strong threshold is not a strong sign", () => {
    busyRoomFor("bot-a").note({ ...quiet, talkShare: BUSY_ROOM.TALK_SHARE_STRONG }, T0);
    expect(busyRoomFor("bot-a").state(T0).on).toBe(false);
  });

  test("sound from a mapped screen switches it on", () => {
    busyRoomFor("bot-a").note({ ...quiet, screenSound: true }, T0);
    expect(busyRoomFor("bot-a").state(T0)).toEqual({ on: true, reason: "screen" });
  });

  test("one weaker sign alone does not switch it on, two do", () => {
    const room = busyRoomFor("bot-a");
    room.note({ ...quiet, talkThroughWake: true }, T0);
    expect(room.state(T0).on).toBe(false);
    room.note({ ...quiet, talkThroughWake: true, directions: 2 }, T0 + 1);
    expect(room.state(T0 + 1)).toEqual({ on: true, reason: "two_signs" });
  });

  test("each weaker sign counts: talk share, talk through the wake, two directions, loud background", () => {
    const weak: Partial<RoomSigns>[] = [
      { talkShare: BUSY_ROOM.TALK_SHARE_WEAK },
      { talkThroughWake: true },
      { directions: 2 },
      { backgroundDbfs: BUSY_ROOM.BACKGROUND_WEAK_DBFS },
    ];
    for (let i = 0; i < weak.length; i++) {
      for (let j = i + 1; j < weak.length; j++) {
        __resetBusyRoomsForTests();
        busyRoomFor("bot-a").note({ ...quiet, ...weak[i], ...weak[j] }, T0);
        expect(busyRoomFor("bot-a").state(T0)).toEqual({ on: true, reason: "two_signs" });
      }
    }
  });

  test("a number the body cannot measure (null) is not a sign", () => {
    busyRoomFor("bot-a").note({ talkShare: null, talkThroughWake: null, directions: null, screenSound: false, backgroundDbfs: null }, T0);
    expect(busyRoomFor("bot-a").state(T0).on).toBe(false);
  });

  test("it stays on for the stay time after the last sign, then goes off", () => {
    const room = busyRoomFor("bot-a");
    room.note({ ...quiet, screenSound: true }, T0);
    room.note(quiet, T0 + 1000);
    expect(room.state(T0 + BUSY_ROOM.STAY_ON_MS - 1)).toEqual({ on: true, reason: "screen" });
    expect(room.state(T0 + BUSY_ROOM.STAY_ON_MS + 1)).toEqual({ on: false, reason: "quiet" });
  });

  test("a later sign restarts the stay time", () => {
    const room = busyRoomFor("bot-a");
    room.note({ ...quiet, screenSound: true }, T0);
    room.note({ ...quiet, talkShare: 0.9 }, T0 + 60_000);
    expect(room.state(T0 + BUSY_ROOM.STAY_ON_MS + 1)).toEqual({ on: true, reason: "talk_share" });
  });

  test("a real second voice after a turn keeps it on longer", () => {
    const room = busyRoomFor("bot-a");
    room.note({ ...quiet, screenSound: true }, T0);
    const late = T0 + BUSY_ROOM.STAY_ON_MS - 1000;
    room.afterTurn({ secondVoice: true }, late);
    expect(room.state(late + BUSY_ROOM.STAY_ON_MS - 1).on).toBe(true);
    expect(room.state(late + BUSY_ROOM.STAY_ON_MS + 1).on).toBe(false);
  });

  test("an empty second stream switches it off sooner, and never later", () => {
    const room = busyRoomFor("bot-a");
    room.note({ ...quiet, screenSound: true }, T0);
    room.afterTurn({ secondVoice: false }, T0 + 1000);
    expect(room.state(T0 + 1000 + BUSY_ROOM.EMPTY_STREAM_STAY_MS - 1).on).toBe(true);
    expect(room.state(T0 + 1000 + BUSY_ROOM.EMPTY_STREAM_STAY_MS + 1).on).toBe(false);
    __resetBusyRoomsForTests();
    const other = busyRoomFor("bot-a");
    other.note({ ...quiet, screenSound: true }, T0);
    const nearEnd = T0 + BUSY_ROOM.STAY_ON_MS - 10;
    other.afterTurn({ secondVoice: false }, nearEnd);
    expect(other.state(T0 + BUSY_ROOM.STAY_ON_MS + 1).on).toBe(false);
  });

  test("a turn result while off does not switch it on", () => {
    busyRoomFor("bot-a").afterTurn({ secondVoice: true }, T0);
    expect(busyRoomFor("bot-a").state(T0).on).toBe(false);
  });

  test("bots are separate, and the reset forgets them", () => {
    busyRoomFor("bot-a").note({ ...quiet, screenSound: true }, T0);
    expect(busyRoomFor("bot-b").state(T0).on).toBe(false);
    __resetBusyRoomsForTests();
    expect(busyRoomFor("bot-a").state(T0).on).toBe(false);
  });

  test("the thresholds live in one place and match the design note", () => {
    expect(BUSY_ROOM.TALK_SHARE_STRONG).toBe(0.4);
    expect(BUSY_ROOM.STAY_ON_MS).toBe(5 * 60_000);
    expect(BUSY_ROOM.USE_MIN_MATCH).toBe(0.45);
    expect(BUSY_ROOM.USE_MIN_GAP).toBe(0.25);
    expect(BUSY_ROOM.EMPTY_STREAM_STAY_MS).toBeLessThan(BUSY_ROOM.STAY_ON_MS);
  });
});
