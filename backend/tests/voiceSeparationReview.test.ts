// The second review's cases for voice separation (docs/design/voice-separation-2027-01-01.md), through the real voice route.
import { afterEach, beforeEach, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { people, settingsValues } from "@/db/schema";
import { enrollVoiceSample } from "@/lib/biometricPrints";
import { busyRoomFor, __resetBusyRoomsForTests } from "@/lib/busyRoom";
import { deleteDevice } from "@/lib/devices";
import { __resetRoomsForTests } from "@/lib/placeRoom";
import { __resetSourceLabelsForTests } from "@/lib/robotSourceLabel";
import { __resetTurnTraceForTests, turnTraces } from "@/lib/robotTurnTrace";
import { setHouseholdSettingValue, setValue } from "@/lib/settings";
import { __setStackClientForTests } from "@/lib/stackEngine";
import { __resetWakerSamplesForTests, wakerSampleFor } from "@/lib/wakerSample";
import { DEVICE_AMBIENT_KEY } from "@/settings/ambientKeys";
import { TURN_TRACE_KEY } from "@/settings/diagnosticKeys";
import type { PersonRow } from "@/types";
import { resetDb } from "./reset-db";
import { PERSON, room } from "./sourceRoomRig";
import { fakeStack } from "./voiceSeparationRig";

const ASK = "what is the weather today";
const NEXT = "what time is it now";
const HELLO = { woke: "wake_word", wake_rad: PERSON };
const say = (more: Partial<Parameters<typeof room>[0]> = {}) => room({ hello: HELLO, surveyed: true, audio: 25, lines: [[ASK, PERSON]], ...more });
const reasons = () => turnTraces().flatMap((row) => row.stages.map((s) => s.reason ?? ""));
type Bot = { actor: PersonRow; deviceId: string };
const busy = (bot: Bot) => { busyRoomFor(bot.deviceId).note({ talkShare: 0.9, talkThroughWake: null, directions: null, screenSound: false, backgroundDbfs: null }, Date.now()); };
const sampledBusy = (bot: Bot) => { wakerSampleFor(bot.deviceId).add([1, 0, 0, 0]); busy(bot); };
const held = (deviceId: string) => wakerSampleFor(deviceId).vectors().length;
/** A full-size voice print along one axis: two different axes are two different people. */
const print = (axis: number) => Array.from({ length: 192 }, (_, i) => (i === axis ? 1 : 0));
const allow = (who: PersonRow) => {
  expect(setValue(who, `person:${who.id}`, "person.voice.match", true).ok).toBe(true);
  db.insert(settingsValues).values({ scope: `person:${who.id}`, key: "person.voice_print.enrollment", value: "true", hlc: "00000000000000000000000000", source: "test", setBy: null, updatedAt: new Date().toISOString() }).run();
};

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

test("a name heard only in the microphone's own audio keeps those words for the turn", async () => {
  const line = "Rivet what is on my calendar";
  fakeStack({ clean: "put the red shirt in the wash" });
  const { turns } = await say({ lines: [[line, PERSON]], setup: sampledBusy });
  expect(turns).toEqual([line]);
  expect(reasons()).toContain("sep:kept:name");
}, 30_000);

test("a crisis line is never separated and never waits", async () => {
  const crisis = "I want to kill myself";
  const stack = fakeStack({ clean: "put eggs on the list", delaysMs: [20_000] });
  const { turns } = await say({ lines: [[crisis, PERSON]], setup: sampledBusy });
  expect(turns).toEqual([crisis]);
  expect(stack.separated).toEqual([]);
  expect(reasons()).toContain("sep:kept:safety");
}, 30_000);

test("a crisis line does not wait behind an earlier line that is still being separated", async () => {
  const crisis = "I want to kill myself";
  fakeStack({ clean: "put eggs on the list", delaysMs: [20_000] });
  const { sent } = await say({ lines: [[ASK, PERSON], [crisis, PERSON]], together: true, setup: sampledBusy });
  // Both lines are taken, each on the words as heard, long before the first separation answers.
  const heard = sent.filter((m): m is string => typeof m === "string").map((m) => JSON.parse(m)).filter((m) => m.type === "transcript" && m.role === "user").map((m) => m.text);
  expect(heard).toEqual([ASK, crisis]);
}, 30_000);

test("a voice that is not the enrolled one never joins the sample", async () => {
  const stack = fakeStack({ clean: "unused", voice: () => print(1) });
  const { turns, deviceId } = await say({ setup: (bot) => { allow(bot.actor); expect(enrollVoiceSample(bot.actor, bot.actor.id, print(0)).ok).toBe(true); } });
  expect(turns).toEqual([ASK]);
  expect(stack.checked).toEqual([]);
  expect(held(deviceId)).toBe(0);
}, 30_000);

test("a teenager's enrolled voice on an adult's bot never joins the sample", async () => {
  const stack = fakeStack({ clean: "unused", voice: () => print(2) });
  const { deviceId } = await say({
    setup: () => {
      const owner = db.select().from(people).where(eq(people.displayName, "Sage")).get()!;
      db.insert(people).values({ ...owner, id: "person-teenjuniper", displayName: "Juniper", role: "teen" }).run();
      const teen = db.select().from(people).where(eq(people.id, "person-teenjuniper")).get()!;
      allow(teen);
      expect(enrollVoiceSample(teen, teen.id, print(2))).toMatchObject({ ok: true });
    },
  });
  expect(stack.checked).toEqual([]);
  expect(held(deviceId)).toBe(0);
}, 30_000);

for (const [what, change] of [
  ["listening is turned off", (bot: Bot) => { setValue(bot.actor, `device:${bot.deviceId}`, DEVICE_AMBIENT_KEY, "none"); }],
  ["the bot is removed", (bot: Bot) => { deleteDevice(bot.deviceId, bot.actor.id); }],
] as const) {
  test(`nothing joins the sample when ${what} while the check is in flight`, async () => {
    let bot: Bot | null = null;
    const stack = fakeStack({ clean: "unused", onCheck: () => change(bot!) });
    const { deviceId } = await say({ setup: (made) => { bot = made; } });
    expect(stack.checked.length).toBe(1);
    expect(held(deviceId)).toBe(0);
  }, 30_000);
}

test("a second person asking while the sampled one talks quietly nearby keeps the words as heard", async () => {
  const stack = fakeStack({ clean: "and then we drove to the lake", wakerShare: 0.3 });
  const { turns } = await say({ setup: sampledBusy });
  expect(stack.separated.length).toBe(1);
  expect(turns).toEqual([ASK]);
  expect(reasons()).toContain("sep:kept:weak");
}, 30_000);

test("a quiet room neither asks for the part nor checks a line while it is not installed", async () => {
  const stack = fakeStack({ clean: "unused", partState: "notInstalled" });
  await say({ lines: [[ASK, PERSON], [NEXT, PERSON]] });
  expect(stack.installed).toEqual([]);
  expect(stack.checked).toEqual([]);
}, 30_000);

test("the first busy line asks for the part, once", async () => {
  const stack = fakeStack({ clean: "unused", partState: "notInstalled", wordsMissing: true });
  await say({ lines: [[ASK, PERSON], [NEXT, PERSON]], setup: sampledBusy });
  expect(stack.installed).toEqual(["mossformer2-ss-16k"]);
}, 30_000);

test("only the first line after a wake joins the sample: a follow-up never does, whoever says it", async () => {
  const stack = fakeStack({ clean: "unused" });
  const { turns, deviceId } = await say({ lines: [[ASK, PERSON], [NEXT, PERSON]] });
  expect(turns).toEqual([ASK, NEXT]);
  expect(stack.checked).toEqual([0.01]);
  expect(held(deviceId)).toBe(1);
}, 30_000);

test("when the line that woke the bot is not one voice, the follow-up does not take its place", async () => {
  const stack = fakeStack({ clean: "unused", mix: (level) => (level === 0.01 ? 0.3 : 0.002) });
  const { deviceId } = await say({ lines: [[ASK, PERSON], [NEXT, PERSON]] });
  expect(stack.checked).toEqual([0.01]);
  expect(held(deviceId)).toBe(0);
}, 30_000);
