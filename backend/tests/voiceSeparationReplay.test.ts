// Voice separation on the real bot voice route (docs/design/voice-separation-2027-01-01.md): a screen line switches it on, the next
// mixed line is separated and the turn gets the waker's words, while speaker evidence, the TV check and safety keep the unseparated ones.
import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { people } from "@/db/schema";
import { busyRoomFor, __resetBusyRoomsForTests } from "@/lib/busyRoom";
import { BUSY_ROOM } from "@/lib/busyRoomThresholds";
import { issueDeviceToken } from "@/lib/deviceTokens";
import { __resetRoomsForTests } from "@/lib/placeRoom";
import { floorFor } from "@/lib/robotFloor";
import { __resetSourceLabelsForTests } from "@/lib/robotSourceLabel";
import { __resetWakerSamplesForTests, wakerSampleFor } from "@/lib/wakerSample";
import * as tv from "@/lib/robotTvDirection";
import { __resetTurnTraceForTests, turnTraces } from "@/lib/robotTurnTrace";
import { setHouseholdSettingValue, setValue } from "@/lib/settings";
import { __setStackClientForTests } from "@/lib/stackEngine";
import { DEVICE_AMBIENT_KEY } from "@/settings/ambientKeys";
import { TURN_TRACE_KEY } from "@/settings/diagnosticKeys";
import { TestClient } from "./client";
import { resetDb } from "./reset-db";
import { lineLevel, pairedBot, PERSON, room, TV } from "./sourceRoomRig";
import { fakeStack } from "./voiceSeparationRig";

const ASK = "what is the weather today";
const NEWS = "Tonight the council voted to close the old bridge for repairs";
const MIXED = "put eggs on the list the council said closed";
const CLEAN = "put eggs on the list please";
const HELLO = { woke: "wake_word", wake_rad: PERSON };
const LINES: Array<[string, number]> = [[ASK, PERSON], [NEWS, TV], [MIXED, PERSON]];
// The wake's floor answers any line, so it is closed once the waker's first line is taken: the later lines are judged by who is speaking.
const say = (more: Partial<Parameters<typeof room>[0]> = {}) => room({
  hello: HELLO, surveyed: true, audio: 25, lines: LINES, ...more,
  between: (index, bot) => { if (index === 0) floorFor(bot.deviceId).close("closed"); more.between?.(index, bot); },
});
const reasons = () => turnTraces().flatMap((row) => row.stages.map((s) => s.reason ?? ""));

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

test("a quiet room separates no line's words, and only checks that the line that woke the bot is one voice", async () => {
  const stack = fakeStack({ clean: CLEAN });
  const { turns } = await say({ lines: [[ASK, PERSON], [MIXED, PERSON]] });
  expect(stack.separated).toEqual([]);
  expect(stack.checked).toEqual([0.01]); // the line that woke the bot, never a follow-up
  expect(turns).toEqual([ASK, MIXED]);
  expect(reasons()).toContain("sep:off:quiet");
}, 30_000);

test("a screen line switches it on and the next mixed line is separated, and a strong match sends the separated words to the turn", async () => {
  const stack = fakeStack({ clean: CLEAN });
  const { turns, deviceId } = await say();
  expect(stack.separated).toEqual([Math.round(lineLevel(2) * 100) / 100]);
  expect(stack.references).toEqual([[[1, 0, 0, 0]]]);
  expect(turns).toEqual([ASK, CLEAN]);
  expect(busyRoomFor(deviceId).state(Date.now())).toEqual({ on: true, reason: "screen" });
}, 30_000);

test("a weak match keeps the unseparated words", async () => {
  const stack = fakeStack({ clean: CLEAN, scores: [0.3, 0.1] });
  const { turns } = await say();
  expect(stack.separated.length).toBe(1);
  expect(turns).toEqual([ASK, MIXED]);
  expect(reasons()).toContain("sep:kept:weak");
}, 30_000);

test("crisis words only in the unseparated words still reach the safety path", async () => {
  const crisis = "I want to kill myself the council said closed";
  const stack = fakeStack({ clean: CLEAN });
  const { turns } = await say({ lines: [[ASK, PERSON], [NEWS, TV], [crisis, PERSON]] });
  expect(stack.separated).toEqual([]);
  expect(turns).toEqual([ASK, crisis]);
  expect(reasons()).toContain("sep:kept:safety");
}, 30_000);

test("speaker evidence and the TV content judge get the unseparated words and audio", async () => {
  const real = tv.automaticTvDirectionDropForTurn;
  const judged: string[] = [];
  const spy = spyOn(tv, "automaticTvDirectionDropForTurn").mockImplementation(((input: Parameters<typeof real>[0]) => { judged.push(input.text); return real(input); }) as typeof real);
  try {
    const stack = fakeStack({ clean: CLEAN });
    const { turns } = await say();
    expect(turns).toEqual([ASK, CLEAN]);
    expect(judged).toEqual([ASK, NEWS, MIXED]);
    // Every voice print is of a line's own microphone audio, never of a separated stream.
    const lineLevels = LINES.map((_, i) => Math.round(lineLevel(i) * 100) / 100);
    expect(stack.embedded.length).toBeGreaterThan(0);
    expect(stack.embedded.filter((level) => !lineLevels.includes(level))).toEqual([]);
    expect(stack.embedded).toContain(lineLevels[2]!);
  } finally { spy.mockRestore(); }
}, 30_000);

test("an empty second stream switches it off sooner", async () => {
  fakeStack({ clean: CLEAN, silentOther: true });
  const later = () => Date.now() + BUSY_ROOM.EMPTY_STREAM_STAY_MS + 1_000;
  const stillOn: boolean[] = [];
  await say({ between: (_index, bot) => { stillOn.push(busyRoomFor(bot.deviceId).state(later()).on); } });
  expect(stillOn).toEqual([false, true, false]);
}, 30_000);

for (const mode of ["on_demand", "none"] as const) {
  test(`a bot whose device.ambient is ${mode} never asks for separation`, async () => {
    const stack = fakeStack({ clean: CLEAN });
    const { turns } = await say({ between: (index, bot) => { if (index === 0) expect(setValue(bot.actor, `device:${bot.deviceId}`, DEVICE_AMBIENT_KEY, mode).ok).toBe(true); } });
    expect(stack.separated).toEqual([]);
    expect(turns).toEqual([ASK, MIXED]);
    expect(reasons()).toContain("sep:off:ambient");
  }, 30_000);
}

test("a minor's bot left at its default never asks for separation", async () => {
  const stack = fakeStack({ clean: CLEAN });
  const childBot = async () => {
    await pairedBot();
    const client = new TestClient();
    await client.post("/api/auth/login", { displayName: "Sage", secret: "correcthorse" });
    const grownUp = db.select().from(people).where(eq(people.displayName, "Sage")).get()!;
    db.insert(people).values({ ...grownUp, id: "per-child-oliver", displayName: "Oliver", role: "child" }).run();
    const actor = db.select().from(people).where(eq(people.id, "per-child-oliver")).get()!;
    return { actor, deviceId: issueDeviceToken(actor.id, "robot", "Pippa").deviceId };
  };
  await say({ bot: childBot, surveyed: false, setup: (bot) => { busyRoomFor(bot.deviceId).note({ talkShare: 0.9, talkThroughWake: null, directions: null, screenSound: false, backgroundDbfs: null }, Date.now()); }, lines: [[ASK, PERSON]] });
  expect(stack.separated).toEqual([]);
  expect(stack.checked).toEqual([]);
  expect(reasons()).toContain("sep:off:ambient");
}, 30_000);

test("a line at the clip cap is not separated", async () => {
  const stack = fakeStack({ clean: CLEAN });
  const { turns } = await say({ audio: 520 });
  expect(stack.separated).toEqual([]);
  expect(turns).toEqual([ASK, MIXED]);
  expect(reasons()).toContain("sep:kept:too_long");
}, 60_000);

test("two quick finals stay in order when the first separation is the slower one", async () => {
  const first = "put the eggs on the shopping list";
  const second = "and also put the milk on it";
  fakeStack({ clean: CLEAN, delaysMs: [400, 0], words: (level) => (level === 0.31 ? first : second) });
  const { sent } = await say({
    together: true,
    lines: [[`${first} news talk`, PERSON], [`${second} news talk`, PERSON]],
    setup: (bot) => { busyRoomFor(bot.deviceId).note({ talkShare: 0.9, talkThroughWake: null, directions: null, screenSound: false, backgroundDbfs: null }, Date.now()); },
  });
  const heard = sent.filter((m): m is string => typeof m === "string" && m.includes('"role":"user"')).map((m) => (JSON.parse(m) as { text: string }).text);
  expect(heard).toEqual([`${first} news talk`, `${second} news talk`]);
}, 30_000);

const OTHER_VOICE = [0, 1, 0, 0];
const level = (index: number) => Math.round(lineLevel(index) * 100) / 100;
const switchOn = (deviceId: string) => busyRoomFor(deviceId).note({ talkShare: 0.9, talkThroughWake: null, directions: null, screenSound: false, backgroundDbfs: null }, Date.now());

test("a second person's accepted line does not join the waker sample", async () => {
  const stack = fakeStack({ clean: CLEAN, voice: (l) => (l === level(1) ? OTHER_VOICE : [1, 0, 0, 0]) });
  const { turns } = await say({ lines: [[ASK, PERSON], ["what time is it now", PERSON], [NEWS, TV], [MIXED, PERSON]] });
  expect(turns.length).toBe(3);
  expect(stack.references).toEqual([[[1, 0, 0, 0]]]);
}, 30_000);

test("a line that was not separated strongly while the room is busy does not join the sample", async () => {
  const stack = fakeStack({ clean: CLEAN, scoresByCall: [[0.3, 0.1]], voice: (l) => (l === level(2) ? [0.8, 0.6, 0, 0] : [1, 0, 0, 0]) });
  await say({ lines: [...LINES, ["put milk on the list too", PERSON]] });
  expect(stack.references).toEqual([[[1, 0, 0, 0]], [[1, 0, 0, 0]]]);
}, 30_000);

test("a line whose source is unknown never joins the sample", async () => {
  const stack = fakeStack({ clean: CLEAN });
  const { turns } = await say({ hello: { woke: "wake_word" }, surveyed: false, lines: [[ASK, null], [MIXED, null]], between: (index, bot) => { if (index === 0) switchOn(bot.deviceId); } });
  expect(turns).toEqual([ASK, MIXED]);
  expect(stack.separated).toEqual([]);
  expect(reasons()).toContain("sep:kept:no_sample");
}, 30_000);

test("an accepted line labeled screen never joins the sample", async () => {
  const crisis = "I want to kill myself tonight";
  const stack = fakeStack({ clean: CLEAN });
  // The floor stays open here: a screen line inside it is answered, and still never gives the sample.
  const { turns } = await room({ hello: HELLO, surveyed: true, audio: 25, lines: [[crisis, TV], [MIXED, PERSON]] });
  expect(turns).toEqual([crisis, MIXED]);
  expect(reasons()).toContain("sep:on:screen");
  expect(stack.separated).toEqual([]);
  expect(reasons()).toContain("sep:kept:no_sample");
}, 30_000);

test("a matching stream that holds little of the clip is not taken for the request", async () => {
  const stack = fakeStack({ clean: CLEAN, wakerShare: 0.15 });
  const { turns } = await say();
  expect(stack.separated.length).toBe(1);
  expect(turns).toEqual([ASK, MIXED]);
  expect(reasons()).toContain("sep:kept:weak");
}, 30_000);

test("an accepted line that holds two voices never joins the sample", async () => {
  const stack = fakeStack({ clean: CLEAN, mix: () => 0.13 });
  const { turns } = await say();
  expect(turns).toEqual([ASK, MIXED]);
  expect(stack.checked.length).toBeGreaterThan(0);
  expect(stack.separated).toEqual([]);
  expect(reasons()).toContain("sep:kept:no_sample");
}, 30_000);

for (const check of ["fails", "hangs"] as const) {
  test(`when the one-voice check ${check}, the line does not join and no turn waits for it`, async () => {
    const stack = fakeStack({ clean: CLEAN, check });
    const { turns } = await say();
    expect(turns).toEqual([ASK, MIXED]);
    expect(stack.separated).toEqual([]);
    expect(reasons()).toContain("sep:kept:no_sample");
  }, 30_000);
}

test("a transcriber that never answers does not hold the line or the next one", async () => {
  const limits = BUSY_ROOM as unknown as { TRANSCRIBE_TIMEOUT_MS: number };
  const saved = limits.TRANSCRIBE_TIMEOUT_MS;
  limits.TRANSCRIBE_TIMEOUT_MS = 200;
  try {
    fakeStack({ clean: CLEAN, hang: true });
    const next = "what time is it now";
    const { turns } = await say({ lines: [...LINES, [next, PERSON]] });
    expect(turns).toEqual([ASK, MIXED, next]);
    expect(reasons()).toContain("sep:kept:unavailable");
  } finally { limits.TRANSCRIBE_TIMEOUT_MS = saved; }
}, 30_000);

test("a guest's bot never asks for separation", async () => {
  const stack = fakeStack({ clean: CLEAN });
  const guestBot = async () => {
    await pairedBot();
    const grownUp = db.select().from(people).where(eq(people.displayName, "Sage")).get()!;
    db.insert(people).values({ ...grownUp, id: "per-guest-oliver", displayName: "Oliver", role: "guest" }).run();
    const actor = db.select().from(people).where(eq(people.id, "per-guest-oliver")).get()!;
    return { actor, deviceId: issueDeviceToken(actor.id, "robot", "Pippa").deviceId };
  };
  await say({ bot: guestBot, surveyed: false, setup: (bot) => switchOn(bot.deviceId), lines: [[ASK, PERSON]] });
  expect(stack.separated).toEqual([]);
  expect(stack.checked).toEqual([]);
  expect(reasons()).toContain("sep:off:ambient");
}, 30_000);

test("a clip the bot kept before a look is never separated", async () => {
  const kept = "is it going to rain tomorrow";
  const stack = fakeStack({ clean: CLEAN });
  const { turns } = await say({
    lines: [[ASK, PERSON], [kept, PERSON]], overheard: [1],
    judge: async () => ({ style: "conversation", could_be_for_me: "yes", name_use: "none" }),
    between: (index, bot) => { if (index === 0) switchOn(bot.deviceId); },
  });
  expect(reasons()).toContain("overheard_ask"); // the clip was heard and judged
  expect(turns).toEqual([ASK]);
  expect(stack.separated).toEqual([]);
}, 30_000);

test("the waker sample outlives the socket, so a new call in a busy room has one", async () => {
  const stack = fakeStack({ clean: CLEAN });
  const first = await say({ lines: [[ASK, PERSON]] });
  switchOn(first.deviceId);
  const { turns } = await say({ bot: async () => ({ actor: first.actor, deviceId: first.deviceId }), surveyed: false, lines: [[MIXED, PERSON]] });
  expect(stack.references).toEqual([[[1, 0, 0, 0]]]);
  expect(turns).toEqual([CLEAN]);
}, 40_000);

const QUIET_LINES: Array<[string, number]> = [ASK, "what time is it now", "what day is it today", "is it going to rain", "how warm is it outside"].map((line) => [line, PERSON]);

test("once the sample holds three clean lines no more one-voice checks are made", async () => {
  const stack = fakeStack({ clean: CLEAN });
  const bot = await pairedBot();
  // Each conversation starts with a wake, so each can add one line.
  for (let i = 0; i <= BUSY_ROOM.SAMPLE_ENOUGH; i++) await say({ bot: async () => bot, surveyed: i === 0, lines: [[ASK, PERSON]] });
  expect(stack.checked.length).toBe(BUSY_ROOM.SAMPLE_ENOUGH);
  expect(wakerSampleFor(bot.deviceId).vectors().length).toBe(3);
}, 60_000);

test("five weak separated turns in a row drop the sample", async () => {
  const stack = fakeStack({ clean: CLEAN, scores: [0.3, 0.1] });
  const held: number[] = [];
  const setup = (bot: { deviceId: string }) => {
    wakerSampleFor(bot.deviceId).add([1, 0, 0, 0]);
    busyRoomFor(bot.deviceId).note({ talkShare: 0.9, talkThroughWake: null, directions: null, screenSound: false, backgroundDbfs: null }, Date.now());
  };
  await say({ lines: QUIET_LINES, setup, between: (_index, bot) => { held.push(wakerSampleFor(bot.deviceId).vectors().length); } });
  expect(stack.separated.length).toBe(BUSY_ROOM.SAMPLE_WEAK_RESET);
  expect(held).toEqual([1, 1, 1, 1, 0]);
}, 60_000);
