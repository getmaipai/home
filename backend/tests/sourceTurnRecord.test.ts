// The turn record says where each heard line came from (docs/design/source-from-room-map-2026-12-31.md, "The turn record"): the label
// and its cues as tokens on the turn's own trace, read from the diagnostics file. Tokens only: no bearing, no screen kind, and no heard
// words for a line the robot did not answer.
import { afterEach, beforeEach, expect, test } from "bun:test";
import { __resetRoomsForTests } from "@/lib/placeRoom";
import { __resetTurnTraceForTests, turnTraces } from "@/lib/robotTurnTrace";
import { setHouseholdSettingValue } from "@/lib/settings";
import { __setStackClientForTests } from "@/lib/stackEngine";
import { TURN_TRACE_KEY } from "@/settings/diagnosticKeys";
import { resetDb } from "./reset-db";
import { PERSON, room, TV } from "./sourceRoomRig";

const NEWS = "Tonight the council voted to close the old bridge for repairs";
const ASK = "what is the weather today";

beforeEach(() => {
  resetDb();
  __resetRoomsForTests();
  __resetTurnTraceForTests();
  setHouseholdSettingValue(TURN_TRACE_KEY, true);
  __setStackClientForTests({ speakerEmbedding: async () => { throw new Error("no engine in this test"); } } as never);
});
afterEach(() => { __setStackClientForTests(null); setHouseholdSettingValue(TURN_TRACE_KEY, false); __resetTurnTraceForTests(); });

test("a television line and a person's line each leave their source, cues and verdict on the turn record, and no bearing", async () => {
  const { turns } = await room({ hello: { woke: "wake_word", wake_rad: PERSON }, surveyed: true, lines: [[NEWS, TV], [ASK, PERSON]] });
  expect(turns).toEqual([ASK]);

  const rows = turnTraces();
  const reasons = (row: (typeof rows)[number], stage: string) => row.stages.filter((s) => s.stage === stage).map((s) => s.reason);
  const tv = rows.find((row) => reasons(row, "not_addressed").includes("src:screen"));
  expect(tv).toBeDefined();
  expect(reasons(tv!, "not_addressed")).toEqual(expect.arrayContaining(["source_screen", "src:screen", "cue:map_screen"]));
  // How the name was read is one token beside the reason: this line had no name in it.
  expect(reasons(tv!, "not_addressed")).toContain("name:none");
  const person = rows.find((row) => reasons(row, "addressed").includes("src:person"));
  expect(person).toBeDefined();
  expect(reasons(person!, "addressed").some((r) => r?.startsWith("cue:"))).toBe(true);
  // Tokens only: nothing on the record says where the screen is or what kind it is, and the television's words are not kept.
  const written = JSON.stringify(rows);
  expect(written).not.toMatch(/bearing|yaw|-60|"tv"|television/i);
  expect(written).not.toContain("council");
}, 30_000);

test("the wake phrase from the screen's direction is answered; a bare name from there is only offered", async () => {
  const woke = await room({ hello: { woke: "wake_word", wake_rad: PERSON }, surveyed: true, lines: [["Hey Rivet, what is the weather today", TV]] });
  expect(woke.turns).toEqual(["Hey Rivet, what is the weather today"]);
  const answered = turnTraces().flatMap((row) => row.stages.filter((s) => s.stage === "addressed").map((s) => s.reason));
  expect(answered).toContain("name_address");
  expect(answered).toContain("src:screen");

  __resetTurnTraceForTests();
  const bare = await room({ hello: { woke: "wake_word", wake_rad: PERSON }, surveyed: true, lines: [["Rivet, get over here", TV]] });
  expect(bare.turns).toEqual([]);
  const reasons = turnTraces().flatMap((row) => row.stages.filter((s) => s.stage === "not_addressed").map((s) => s.reason));
  expect(reasons).toContain("name_no_face");
  expect(reasons).toContain("name:address");
  expect(reasons).not.toContain("source_screen");
}, 60_000);

// The owner's failing turn, 2027-01-02 (tr-476b42938d): name:address, src:screen, cue:map_screen, no face, set aside as name_no_face.
test("the wake phrase is answered from a screen's direction even after television words, and only the request after it is answered", async () => {
  const said = "and now the weather for tonight hey rivet what is the weather today";
  const { turns } = await room({ hello: { woke: "wake_word", wake_rad: PERSON }, surveyed: true, lines: [[said, TV]] });
  expect(turns).toEqual(["hey rivet what is the weather today"]);
  const answered = turnTraces().flatMap((row) => row.stages.filter((s) => s.stage === "addressed").map((s) => s.reason));
  expect(answered).toContain("name_address");
  expect(answered).toContain("src:screen");
}, 60_000);
