// A bot's room readings reach the busy-room switch (docs/design/voice-separation-2027-01-01.md, "When it runs"), through the real voice
// route: asked for only from a bot that listens all the time, kept in memory only, and what Home decides goes back to the bot and its page.
import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { people } from "@/db/schema";
import { busyRoomFor, __resetBusyRoomsForTests } from "@/lib/busyRoom";
import { issueDeviceToken } from "@/lib/deviceTokens";
import { __resetHearingHelpForTests } from "@/lib/hearingHelp";
import { __resetRoomsForTests } from "@/lib/placeRoom";
import { __resetSourceLabelsForTests } from "@/lib/robotSourceLabel";
import { __resetTurnTraceForTests, turnTraceDir, turnTraces } from "@/lib/robotTurnTrace";
import { setHouseholdSettingValue, setValue } from "@/lib/settings";
import { __setStackClientForTests } from "@/lib/stackEngine";
import { __resetWakerSamplesForTests } from "@/lib/wakerSample";
import { DEVICE_AMBIENT_KEY } from "@/settings/ambientKeys";
import { DEVICE_PEOPLE_GATE_KEY } from "@/settings/peopleGateKeys";
import { TURN_TRACE_KEY } from "@/settings/diagnosticKeys";
import { TestClient } from "./client";
import { resetDb } from "./reset-db";
import { pairedBot, PERSON, room, TV } from "./sourceRoomRig";
import { fakeStack } from "./voiceSeparationRig";

const ASK = "what is the weather today";
const NEXT = "what time is it now";
const HELLO = { woke: "wake_word", wake_rad: PERSON };
const NOTHING = { talk_share: null, talk_through_wake: null, directions_deg: null, background_dbfs: null };
const sample = (more: Partial<Record<keyof typeof NOTHING, unknown>>, faces = true) => ({
  v: 2, t_ns: 1, speech: true, voice_bearing_deg: 0, align_ms: 0, looked: true,
  faces: faces ? [{ bearing_deg: 0, width_px: 120, age_ms: 0 }] : [], room: { ...NOTHING, ...more },
});
const state = (deviceId: string) => busyRoomFor(deviceId).state(Date.now());
type Bot = { actor: Parameters<typeof setValue>[0]; deviceId: string };
const ambient = (mode: string) => (bot: Bot) => { expect(setValue(bot.actor, `device:${bot.deviceId}`, DEVICE_AMBIENT_KEY, mode).ok).toBe(true); };
const say = (more: Partial<Parameters<typeof room>[0]> = {}) => room({ hello: HELLO, surveyed: true, audio: 25, lines: [[ASK, PERSON]], ...more });
const json = (sent: unknown[]) => sent.filter((m): m is string => typeof m === "string").map((m) => JSON.parse(m) as Record<string, unknown>);
const accepts = (sent: unknown[]) => json(sent).find((m) => m.type === "session_start")!.accepts;
const help = (sent: unknown[]) => json(sent).filter((m) => m.type === "hearing_help").map((m) => [m.on, m.reason]);

beforeEach(() => {
  resetDb();
  __resetRoomsForTests();
  __resetSourceLabelsForTests();
  __resetBusyRoomsForTests();
  __resetWakerSamplesForTests();
  __resetHearingHelpForTests();
  __resetTurnTraceForTests();
  setHouseholdSettingValue(TURN_TRACE_KEY, true);
  fakeStack({ clean: "put eggs on the list please" });
});
afterEach(() => { __setStackClientForTests(null); setHouseholdSettingValue(TURN_TRACE_KEY, false); __resetTurnTraceForTests(); });

test("room readings are asked for only from a bot that listens all the time", async () => {
  expect(accepts((await say()).sent)).toEqual(["source_evidence_v2", "source_evidence_room"]);
  for (const mode of ["on_demand", "none"]) {
    resetDb();
    expect(accepts((await say({ setup: ambient(mode) })).sent)).toEqual(["source_evidence_v2"]);
  }
}, 40_000);

test("a minor's and a guest's bot are not asked", async () => {
  for (const role of ["child", "guest"] as const) {
    resetDb();
    const bot = async () => {
      await pairedBot();
      const grownUp = db.select().from(people).where(eq(people.displayName, "Sage")).get()!;
      db.insert(people).values({ ...grownUp, id: `per-${role}`, displayName: "Oliver", role }).run();
      const actor = db.select().from(people).where(eq(people.id, `per-${role}`)).get()!;
      return { actor, deviceId: issueDeviceToken(actor.id, "robot", "Pippa").deviceId };
    };
    expect(accepts((await say({ bot, surveyed: false })).sent)).toEqual(["source_evidence_v2"]);
  }
}, 40_000);

test("a sample with a room block keeps its faces and bearing", async () => {
  const gate = (bot: Bot) => { expect(setValue(bot.actor, `device:${bot.deviceId}`, DEVICE_PEOPLE_GATE_KEY, true).ok).toBe(true); };
  const { turns } = await say({ setup: gate, evidence: { 0: [sample({ talk_share: 0.1 }), sample({ talk_share: 0.1 })] } });
  expect(turns).toEqual([ASK]);
}, 30_000);

test("a lot of talk switches separation on for the next line, and the bot is told", async () => {
  const { sent, deviceId } = await say({ lines: [[ASK, PERSON], [NEXT, PERSON]], evidence: { 0: [sample({ talk_share: 0.5 })] } });
  expect(state(deviceId)).toEqual({ on: true, reason: "talk_share" });
  expect(turnTraces().flatMap((row) => row.stages.map((s) => s.reason))).toContain("sep:on:talk_share");
  expect(help(sent)).toEqual([[true, "talk_share"]]); // sent once: it did not change
}, 30_000);

test("the bot is told again only when the decision changes", async () => {
  const { sent } = await say({ lines: [[ASK, PERSON], [NEXT, PERSON], ["Tonight the council voted to close the old bridge for repairs", TV], [ASK, PERSON]] });
  expect(help(sent)).toEqual([[false, "quiet"], [true, "screen"]]);
}, 40_000);

test("a bearing at a mapped screen switches it on", async () => {
  const { deviceId } = await say({ evidence: { 0: [sample({ directions_deg: [-55] })] } });
  expect(state(deviceId)).toEqual({ on: true, reason: "screen" });
}, 30_000);

test("two directions and talk through the wake switch it on", async () => {
  const { deviceId } = await say({ evidence: { 0: [sample({ directions_deg: [10, 50], talk_through_wake: 1 })] } });
  expect(state(deviceId)).toEqual({ on: true, reason: "two_signs" });
}, 30_000);

test("a room block from a bot that was not asked changes nothing", async () => {
  const { deviceId, sent } = await say({ setup: ambient("on_demand"), evidence: { 0: [sample({ talk_share: 0.9 })] } });
  expect(state(deviceId)).toEqual({ on: false, reason: "quiet" });
  expect(help(sent)).toEqual([[false, "ambient"]]);
}, 30_000);

test("nothing from a room block is written to the turn record or printed", async () => {
  const printed: string[] = [];
  const spies = (["log", "info", "warn", "error", "debug"] as const).map((name) => spyOn(console, name).mockImplementation((...args: unknown[]) => { printed.push(args.map(String).join(" ")); }));
  try {
    await say({ lines: [[ASK, PERSON], [NEXT, PERSON]], evidence: { 0: [sample({ talk_share: 0.5123, background_dbfs: -33.25, directions_deg: [57.5] })] } });
    const files = ["robot-turns.json", "robot-turns.txt"].map((name) => join(turnTraceDir(), name)).filter((path) => existsSync(path)).map((path) => readFileSync(path, "utf8"));
    expect(files.length).toBe(2);
    expect((files.join("") + printed.join("\n")).match(/0\.5123|33\.25|57\.5|(?<!sep:on:)talk_share"|talk_through|directions_deg|dbfs/i)?.[0]).toBeUndefined();
  } finally { for (const spy of spies) spy.mockRestore(); }
}, 30_000);

test("the bot's page reads the decision and whether the last turn used it", async () => {
  const bot = await say({ lines: [[ASK, PERSON], [NEXT, PERSON]], evidence: { 0: [sample({ talk_share: 0.5 })] } });
  const client = new TestClient();
  const sage = db.select().from(people).where(eq(people.displayName, "Sage")).get()!;
  await client.post("/api/auth/verify-secret", { personId: sage.id, secret: "correcthorse" });
  const answer = await client.get(`/api/devices/${bot.deviceId}/hearing-help`);
  expect(answer.status).toBe(200);
  expect(await answer.json()).toEqual({ on: true, reason: "talk_share", used_last_turn: true });
}, 30_000);
