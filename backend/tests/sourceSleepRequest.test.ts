// The live case of 2027-01-01: the hub had restarted, the bot had no room map, its lines came with no direction, and a television
// kept talking. The owner said "go to sleep" inside the open conversation and the judge set it aside, so the bot could not be sent
// to sleep by voice. A sleep request on a live line reaches the bot unless the line's own source is a screen or the bot's own voice
// (docs/design/source-from-room-map-2026-12-31.md, "After a restart, and when there is no map").
import { afterEach, beforeEach, expect, test } from "bun:test";
import { __resetRoomsForTests } from "@/lib/placeRoom";
import { __resetSourceLabelsForTests } from "@/lib/robotSourceLabel";
import { __resetTurnTraceForTests, turnTraces } from "@/lib/robotTurnTrace";
import { setHouseholdSettingValue, setValue } from "@/lib/settings";
import { __setStackClientForTests } from "@/lib/stackEngine";
import { TURN_TRACE_KEY } from "@/settings/diagnosticKeys";
import { resetDb } from "./reset-db";
import { PERSON, room, TV } from "./sourceRoomRig";

const ASK = "what is the weather today";
const NEWS = "Tonight the council voted to close the old bridge for repairs";
const SPORTS = "And in sports the home team won again in front of a full house last night";
const SLEEP = "go to sleep";

beforeEach(() => {
  resetDb(); __resetRoomsForTests(); __resetSourceLabelsForTests(); __resetTurnTraceForTests();
  setHouseholdSettingValue(TURN_TRACE_KEY, true);
  __setStackClientForTests({ speakerEmbedding: async () => { throw new Error("no engine in this test"); } } as never);
});
afterEach(() => { setHouseholdSettingValue(TURN_TRACE_KEY, false); __resetTurnTraceForTests(); __setStackClientForTests(null); });

const reasons = () => turnTraces().flatMap((row) => row.stages.map((stage) => stage.reason));

test("no map, no directions, a television talking: \"go to sleep\" still reaches the bot", async () => {
  const { turns, sent } = await room({ hello: { woke: "wake_word" }, surveyed: false, lines: [[ASK, null], [NEWS, null], [SPORTS, null], [SLEEP, null]] });
  // A sleep request is answered with the bot's own goodbye, not a model turn. Inside the floor the television's lines are answered too (accepted, 2027-01-02).
  expect(turns).toEqual([ASK, NEWS, SPORTS]);
  const stages = turnTraces().flatMap((row) => row.stages);
  expect(stages.find((stage) => stage.reason === "sleep_request")?.stage).toBe("addressed");
  // Nothing was set aside inside the floor, and the sleep line was taken as the request it is.
  expect(stages.filter((stage) => stage.stage === "not_addressed").length).toBe(0);
  // The bot says its goodbye: a reply starts for the sleep line.
  expect(sent.filter((m) => typeof m === "string" && m.includes('"role":"assistant"')).length).toBeGreaterThanOrEqual(2);
}, 30_000);

test("the same words from the map's television are not a command", async () => {
  const { turns } = await room({ hello: { woke: "wake_word", wake_rad: PERSON }, surveyed: true, lines: [[ASK, PERSON], [SLEEP, TV]] });
  expect(turns).toEqual([ASK]);
  expect(reasons()).not.toContain("sleep_request");
}, 30_000);

test("sleep on request switched off: the line is judged like any other", async () => {
  await room({ hello: { woke: "wake_word" }, surveyed: false, lines: [[ASK, null], [NEWS, null], [SPORTS, null], [SLEEP, null]], setup: ({ actor, deviceId }) => { expect(setValue(actor, `device:${deviceId}`, "robot.sleep.on_request", false).ok).toBe(true); } });
  expect(reasons()).not.toContain("sleep_request");
}, 30_000);
