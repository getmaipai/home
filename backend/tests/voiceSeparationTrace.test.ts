// What a separated turn leaves behind (docs/design/voice-separation-2027-01-01.md): machine tokens on the turn record, the added
// milliseconds the only number, and no match score or room reading on disk or in the console.
import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { __resetBusyRoomsForTests } from "@/lib/busyRoom";
import { __resetRoomsForTests } from "@/lib/placeRoom";
import { __resetSourceLabelsForTests } from "@/lib/robotSourceLabel";
import { __resetWakerSamplesForTests } from "@/lib/wakerSample";
import { __resetTurnTraceForTests, turnTraceDir, turnTraces } from "@/lib/robotTurnTrace";
import { setHouseholdSettingValue } from "@/lib/settings";
import { __setStackClientForTests } from "@/lib/stackEngine";
import { TURN_TRACE_KEY } from "@/settings/diagnosticKeys";
import { resetDb } from "./reset-db";
import { PERSON, room, TV } from "./sourceRoomRig";
import { fakeStack } from "./voiceSeparationRig";

beforeEach(() => {
  resetDb();
  __resetRoomsForTests();
  __resetSourceLabelsForTests();
  __resetBusyRoomsForTests();
  __resetWakerSamplesForTests();
  __resetTurnTraceForTests();
  setHouseholdSettingValue(TURN_TRACE_KEY, true);
});
afterEach(() => { __setStackClientForTests(null); setHouseholdSettingValue(TURN_TRACE_KEY, false); __resetTurnTraceForTests(); });

test("a turn record says separation was off or on and used, with no number but its milliseconds", async () => {
  fakeStack({ clean: "put eggs on the list please" });
  const printed: string[] = [];
  const spies = (["log", "info", "warn", "error", "debug"] as const).map((name) => spyOn(console, name).mockImplementation((...args: unknown[]) => { printed.push(args.map(String).join(" ")); }));
  try {
    await room({ hello: { woke: "wake_word", wake_rad: PERSON }, surveyed: true, audio: 25, lines: [["what is the weather today", PERSON], ["Tonight the council voted to close the old bridge for repairs", TV], ["put eggs on the list the council said", PERSON]] });
    const tokens = turnTraces().flatMap((row) => row.stages.map((s) => s.reason ?? "")).filter((r) => r.startsWith("sep"));
    expect(tokens).toEqual(expect.arrayContaining(["sep:off:quiet", "sep:on:screen", "sep:used"]));
    expect(tokens.filter((r) => /\d/.test(r)).every((r) => /^sep_ms:\d+$/.test(r))).toBe(true);
    expect(tokens.some((r) => /^sep_ms:\d+$/.test(r))).toBe(true);
    const written = readFileSync(join(turnTraceDir(), "robot-turns.json"), "utf8") + readFileSync(join(turnTraceDir(), "robot-turns.txt"), "utf8") + printed.join("\n");
    expect(written).not.toMatch(/0\.8137|0\.1093|talk.?share|dbfs|sep:(?:score|match)/i);
  } finally { for (const spy of spies) spy.mockRestore(); }
}, 30_000);
