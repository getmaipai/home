// A robot that answers from what it knows is on the television glances at it, as a person asked about it would. Driven over the real
// duplex path (gate and reply) and the real turn with a scripted model; the sent aim commands are what is checked.
import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { people } from "@/db/schema";
import { issueDeviceToken } from "@/lib/deviceTokens";
import { makeDuplexDeps } from "@/lib/duplexDeps";
import { __resetAimersForTests, deliver, registerRobotAimer, setRobotBearingOffset, type AimCommand } from "@/lib/findAim";
import { investigateInChat, type InvestigateDeps } from "@/lib/investigateScreen";
import { __resetLlmSupervisorForTests } from "@/lib/llmSupervisor";
import { __resetMediaDialogueForTests, holdMediaTitle } from "@/lib/perception/mediaDialogue";
import { createPlace, recordSighting, robotSourceId, type SurveyView } from "@/lib/placeMemory";
import { __resetRoomsForTests, noteFinishedSurvey } from "@/lib/placeRoom";
import { __resetRobotGeometryForTests, DEFAULT_ROBOT_GEOMETRY, rememberGeometry } from "@/lib/robotGeometry";
import { glanceAtTelevision } from "@/lib/robotSourceFollow";
import { __resetSourceLabelsForTests } from "@/lib/robotSourceLabel";
import { __resetTurnTraceForTests, beginTurnTrace, turnTraces } from "@/lib/robotTurnTrace";
import { setHouseholdSettingValue } from "@/lib/settings";
import { __resetStackEngineForTests } from "@/lib/stackEngine";
import sharp from "sharp";
import * as voiceMatch from "@/lib/voiceMatch";
import { TURN_TRACE_KEY } from "@/settings/diagnosticKeys";
import { TestClient } from "./client";
import { resetDb } from "./reset-db";
import { useDefaultScriptedStack } from "./stackFixture";

const view = (vector: number[]): SurveyView => ({ yaw_deg: 0, pitch_deg: 0, light: "bright", model_id: "image-tool-dinov2-base", model_sha256: "a".repeat(64), vector });
const faces = [12, 8].map((bearing) => ({ v: 1, t_ns: 1, speech: true, voice_bearing_deg: 0, align_ms: 20, looked: true, faces: [{ bearing_deg: bearing - 10, width_px: 80, age_ms: 100 }] }));
let chat: { stop(): Promise<void> } | null = null;
const spies: Array<{ mockRestore(): void }> = [];

beforeEach(() => {
  resetDb();
  __resetRoomsForTests();
  __resetSourceLabelsForTests();
  __resetAimersForTests();
  __resetRobotGeometryForTests();
  __resetMediaDialogueForTests();
  __resetTurnTraceForTests();
  setHouseholdSettingValue(TURN_TRACE_KEY, true);
  useDefaultScriptedStack();
});

afterEach(async () => {
  spies.splice(0).forEach((spy) => spy.mockRestore());
  await chat?.stop();
  chat = null;
  setHouseholdSettingValue(TURN_TRACE_KEY, false);
  __resetTurnTraceForTests();
  __resetStackEngineForTests();
  __resetLlmSupervisorForTests();
  __resetAimersForTests();
  delete process.env.MAIPAI_LLAMA_SERVER_URL;
});

/** An adult's bot in a surveyed room whose television is where `bearing` says, in the room's own frame. Returns what it was told to do. */
async function bot(options: { tv?: number | null; offset?: number; head?: boolean; place?: boolean } = {}) {
  await new TestClient().post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  const actor = db.select().from(people).where(eq(people.displayName, "Sage")).get()!;
  const { deviceId } = issueDeviceToken(actor.id, "robot", "Rivet");
  if (options.place !== false) {
    const now = new Date().toISOString();
    const id = createPlace({ name: "Den", views: [view([1, 0, 0])], things: [{ label: "couch", class: "object", bearing_deg: 40 }], now });
    if (options.tv !== null) recordSighting(id, { views: [], things: [{ label: "tv", class: "screen", bearing_deg: options.tv ?? -90, source_id: robotSourceId(deviceId) }] }, now, { offsetDeg: 0 });
    noteFinishedSurvey({ deviceId, verdict: "known", placeId: id, placeName: "Den", seenAgain: 0, added: 0, dropped: 0, survey: { views: [], things: [] } });
  }
  setRobotBearingOffset(deviceId, options.offset ?? 0);
  if (options.head !== false) rememberGeometry(deviceId, DEFAULT_ROBOT_GEOMETRY);
  const sent: AimCommand[] = [];
  registerRobotAimer(deviceId, (message) => { sent.push(message); });
  return { actor, deviceId, sent };
}

/** One line from the person in front, through the gate and the whole spoken reply. */
async function ask(given: Awaited<ReturnType<typeof bot>>, text = "Rivet, what are we watching"): Promise<string> {
  const { startStubLlmServer } = await import("@maipai/spec/llm/ts/stubServer.js");
  const stub = startStubLlmServer(0, { scriptedChatReply: () => "I think it is The Long Harbor. It is a good one." });
  chat = stub;
  process.env.MAIPAI_LLAMA_SERVER_URL = stub.url;
  spies.push(spyOn(voiceMatch, "computeVoiceVerdict").mockResolvedValue("agree" as never));
  const deps = makeDuplexDeps(given.actor, undefined, given.deviceId);
  await deps.safetyFirstGate!({ text, clip: new Float32Array(16000), evidence: faces, directionRad: Math.PI / 2, traceId: beginTurnTrace() });
  let said = "";
  for await (const sentence of deps.reply!(text, []) as AsyncIterable<string>) said += sentence;
  return said;
}

const reasons = () => turnTraces().flatMap((row) => row.stages.map((stage) => stage.reason));

test("an answer that uses what is on the screen turns the head to the remembered television, once", async () => {
  const given = await bot();
  holdMediaTitle(given.deviceId, "The Long Harbor", "title");
  expect(await ask(given)).toContain("Long Harbor");
  expect(given.sent).toHaveLength(1);
  expect(given.sent[0]).toMatchObject({ type: "command", name: "aim", yaw_deg: -90, hold_s: 3 });
  expect(reasons()).toContain("aim:glance");
});

test("a bot that faces another way gets the television's bearing in its own frame, within plus or minus 180", async () => {
  const given = await bot({ tv: -150, offset: 60 });
  holdMediaTitle(given.deviceId, "The Long Harbor", "title");
  await ask(given);
  expect(given.sent.map((one) => one.yaw_deg)).toEqual([150]);
});

test("no glance without screen knowledge, without a head, without a place or without a television", async () => {
  for (const options of [{ title: false }, { head: false }, { place: false }, { tv: null }] as const) {
    resetDb(); __resetRoomsForTests(); __resetSourceLabelsForTests(); __resetRobotGeometryForTests(); __resetMediaDialogueForTests();
    const given = await bot(options);
    if (!("title" in options)) holdMediaTitle(given.deviceId, "The Long Harbor", "title");
    await ask(given);
    await chat?.stop();
    expect(given.sent).toEqual([]);
  }
});

test("a screen lookup that turned the head itself is not followed by a glance; one that looked elsewhere is", async () => {
  const given = await bot();
  const jpeg = new Uint8Array(await sharp({ create: { width: 32, height: 18, channels: 3, background: "#101830" } }).jpeg().toBuffer());
  registerRobotAimer(given.deviceId, (message) => { given.sent.push(message); if (message.hold_s) deliver(given.deviceId, message.aim_id, { jpeg, pose: { yaw_deg: message.yaw_deg ?? 0, pitch_deg: 0 } as never }); });
  const deps = { now: () => Date.now(), classify: async () => "private" } as unknown as InvestigateDeps;
  const look = (turnId: string, camera: string) => investigateInChat({ actor: given.actor, band: "adult", title: "", camera, deviceId: given.deviceId, conversationId: "c1", temporary: true, turnId }, deps);
  await look("turn-aimed", "");
  const aims = given.sent.length;
  expect(aims).toBeGreaterThan(0);
  glanceAtTelevision(given.deviceId, "turn-aimed");
  expect(given.sent.length).toBe(aims);
  await look("turn-elsewhere", "no-such-camera");
  glanceAtTelevision(given.deviceId, "turn-elsewhere");
  glanceAtTelevision(given.deviceId, "turn-elsewhere");
  // One glance only; its bearing is pinned above (what the aimed look saw may have corrected the map since).
  expect(given.sent.slice(aims).map((one) => one.hold_s)).toEqual([3]);
});
