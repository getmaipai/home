// The separation part is installed on first need (docs/design/voice-separation-2027-01-01.md, "Installing it"): the Stack is asked once a
// day at most, off the turn path, and a turn never waits or fails for it.
import { afterEach, beforeEach, expect, test } from "bun:test";
import { BUSY_ROOM } from "@/lib/busyRoomThresholds";
import { __resetBusyRoomsForTests, busyRoomFor } from "@/lib/busyRoom";
import { __resetRoomsForTests } from "@/lib/placeRoom";
import { __resetSourceLabelsForTests } from "@/lib/robotSourceLabel";
import { __resetTurnTraceForTests, turnTraces } from "@/lib/robotTurnTrace";
import { setHouseholdSettingValue } from "@/lib/settings";
import { __setComponentsFetchForTests } from "@/lib/stackComponents";
import { __setStackClientForTests } from "@/lib/stackEngine";
import { __resetInstallAskForTests, askToInstallSeparation } from "@/lib/voiceSeparateInstallAsk";
import { __resetWakerSamplesForTests, wakerSampleFor } from "@/lib/wakerSample";
import { TURN_TRACE_KEY } from "@/settings/diagnosticKeys";
import { resetDb } from "./reset-db";
import { PERSON, room } from "./sourceRoomRig";
import { fakeStack } from "./voiceSeparationRig";

const ASK = "what is the weather today";
const NEXT = "what time is it now";
const HELLO = { woke: "wake_word", wake_rad: PERSON };

beforeEach(() => {
  resetDb();
  __resetRoomsForTests();
  __resetSourceLabelsForTests();
  __resetBusyRoomsForTests();
  __resetWakerSamplesForTests();
  __resetInstallAskForTests();
  __resetTurnTraceForTests();
  setHouseholdSettingValue(TURN_TRACE_KEY, true);
});
afterEach(() => { __setStackClientForTests(null); setHouseholdSettingValue(TURN_TRACE_KEY, false); __resetTurnTraceForTests(); });

test("the Stack is asked once a day at most, and a refusal is not thrown", async () => {
  const asked: string[] = [];
  __setStackClientForTests({ installPart: async (id: string) => { asked.push(id); throw new Error("no"); } } as never);
  const settled = () => new Promise((resolve) => setTimeout(resolve, 20));
  __setComponentsFetchForTests((async () => Response.json({ components: [] })) as unknown as typeof fetch);
  for (const at of [0, BUSY_ROOM.INSTALL_ASK_MS - 1, BUSY_ROOM.INSTALL_ASK_MS]) { askToInstallSeparation(at); await settled(); }
  expect(asked).toEqual(["mossformer2-ss-16k", "mossformer2-ss-16k"]);
  __setStackClientForTests({} as never);
  __resetInstallAskForTests();
  expect(() => askToInstallSeparation(0)).not.toThrow();
});

test("a one-voice check that finds the part missing does not ask for it", async () => {
  const stack = fakeStack({ clean: "unused", check: "missing" });
  const { turns } = await room({ hello: HELLO, surveyed: true, audio: 25, lines: [[ASK, PERSON], [NEXT, PERSON]] });
  expect(turns).toEqual([ASK, NEXT]);
  expect(stack.installed).toEqual([]);
}, 30_000);

test("a line's words call that finds it missing keeps the words, says so on the turn record and asks", async () => {
  const stack = fakeStack({ clean: "unused", wordsMissing: true });
  const { turns } = await room({
    hello: HELLO, surveyed: true, audio: 25, lines: [[ASK, PERSON]],
    setup: (bot) => { wakerSampleFor(bot.deviceId).add([1, 0, 0, 0]); busyRoomFor(bot.deviceId).note({ talkShare: 0.9, talkThroughWake: null, directions: null, screenSound: false, backgroundDbfs: null }, Date.now()); },
  });
  expect(turns).toEqual([ASK]);
  expect(turnTraces().flatMap((row) => row.stages.map((s) => s.reason))).toContain("sep:kept:not_installed");
  expect(stack.installed).toEqual(["mossformer2-ss-16k"]);
}, 30_000);
