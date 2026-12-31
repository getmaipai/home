import { afterEach, beforeEach, expect, setDefaultTimeout, setSystemTime, spyOn, test } from "bun:test";
import { resetDb } from "./reset-db";
import { useDefaultScriptedStack } from "./stackFixture";
import { createBenchPeople, type BenchPeople } from "../scripts/bench/conversationRunner";
import { runTurnNext } from "@/lib/turnMachine/turnNext";
import { withStub } from "./turnMachine/toolHarness";
import { __resetLlmSupervisorForTests } from "@/lib/llmSupervisor";
import { issueDeviceToken } from "@/lib/deviceTokens";
import type { Face } from "@/lib/pictures/likeness/faces";
import * as notifications from "@/lib/notifications";
import { __setFaceModelForTests } from "@/lib/robotFaces";
import { __resetRobotVisionForTests, __setCaptionForTests, __setLookForTests, acceptFrame } from "@/lib/robotVision";
import { listCameraAlertRules } from "@/lib/perception/cameraAlertStore";
import { __resetWalkInForTests, __setDozeJudgeForTests } from "@/lib/perception/walkInWatch";
import { addWalkInWatch, removeWalkInWatch } from "@/lib/perception/walkInRules";
import { deliverRecognitionToCameraAlerts } from "@/lib/perception/frigateMqtt";
import { __setPicturedForTests } from "@/lib/picturedRegions";
import { setHouseholdSettingValue } from "@/lib/settings";

setDefaultTimeout(30_000);
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0xff, 0xd9]);
const face: Face = { bbox: [0, 0, 16, 16], rightEye: [4, 6], leftEye: [12, 6], nose: [8, 10], rightMouth: [5, 13], leftMouth: [11, 13], score: 0.9 };
const SENTENCE = "tell me when someone walks in";

let people: BenchPeople;
beforeEach(() => {
  resetDb(); useDefaultScriptedStack(); people = createBenchPeople();
  __setLookForTests(null); __setPicturedForTests(async (bytes) => bytes); __resetRobotVisionForTests(); __resetWalkInForTests();
  __setCaptionForTests(async () => "A person in a room.");
  __setFaceModelForTests({ async toPng(jpeg) { return jpeg; }, async detect() { return [face]; }, async embed() { return Float32Array.from({ length: 128 }, (_, i) => i / 128); } });
  setHouseholdSettingValue("home.robots.enabled", true);
});
afterEach(() => { __resetLlmSupervisorForTests(); delete process.env.MAIPAI_LLAMA_SERVER_URL; });

async function say(yes: boolean) {
  const call = [{ id: "watch-1", name: "assistant", args: JSON.stringify({ action: "watch_words", text: SENTENCE }) }];
  const first = await withStub({ calls: (q) => q.tools?.some((t) => t.function.name === "assistant") ? call : undefined, reply: () => "Okay." }, () => runTurnNext(people.owner, "chat", SENTENCE));
  if (!first.ok || first.kind !== "immediate") throw new Error("expected an immediate turn");
  expect(first.value.source).toBe("confirm");
  expect(listCameraAlertRules()).toEqual([]);
  if (yes) expect((await withStub({ calls: () => undefined, reply: () => "Done." }, () => runTurnNext(people.owner, "chat", "yes", { conversationId: first.value.conversation_id }))).ok).toBe(true);
}

test("the spoken sentence creates a rule and a face arriving at a robot notifies (plan P62)", async () => {
  await say(true);
  expect(listCameraAlertRules()).toMatchObject([{ enabled: true, cameras: [], match: { kind: "person" }, recipients: [people.owner.id] }]);
  const { deviceId } = issueDeviceToken(people.owner.id, "robot", "Reachy Mini");
  const sent = spyOn(notifications, "trigger").mockResolvedValue();
  try {
    const now = Date.now();
    for (const at of [now, now + 5_000]) {
      expect((await acceptFrame({ deviceId, bytes: JPEG, people: 1, brightness: "unknown", purpose: "ask", now: at })).ok).toBe(true);
      await Bun.sleep(100);
    }
    const alerts = sent.mock.calls.filter((call) => call[0] === "camera.alert");
    expect(alerts.map((call) => [call[1], call[2]?.recipientId])).toEqual([[{ text: "Someone walked in." }, people.owner.id]]);
    // A camera an admin added counts too, once the 10 minute cooldown is over.
    setSystemTime(new Date(now + 11 * 60_000));
    await deliverRecognitionToCameraAlerts({ source_id: "source-front-door", at: new Date(now + 11 * 60_000).toISOString(), objects: [], people: [{ score: 0.9 }], vehicles: [], packages: [], carriers: [], narration: "Someone is at the front door.", confidence: 0.9, tiers: [], withheld: [] } as never, "event-1");
    expect(sent.mock.calls.filter((call) => call[0] === "camera.alert")).toHaveLength(2);
  } finally { sent.mockRestore(); setSystemTime(); }
});

const MIN = 60_000;
const notices = (sent: { mock: { calls: unknown[][] } }) => sent.mock.calls.filter((call) => call[0] === "camera.alert").map((call) => (call[1] as { text: string }).text);
/** One picture from the robot through the real path, at a chosen time. */
async function lookAt(deviceId: string, at: number, caption = "A person in a room.") {
  setSystemTime(new Date(at));
  __setCaptionForTests(async () => caption);
  expect((await acceptFrame({ deviceId, bytes: JPEG, people: 1, brightness: "unknown", purpose: "ask", now: at })).ok).toBe(true);
  await Bun.sleep(100);
}
async function ask(sentence: string) {
  const call = [{ id: "watch-1", name: "assistant", args: JSON.stringify({ action: "watch_words", text: sentence }) }];
  const first = await withStub({ calls: (q) => q.tools?.some((t) => t.function.name === "assistant") ? call : undefined, reply: () => "Okay." }, () => runTurnNext(people.owner, "chat", sentence));
  if (!first.ok || first.kind !== "immediate") throw new Error("expected an immediate turn");
  expect(first.value.source).toBe("confirm");
  expect((await withStub({ calls: () => undefined, reply: () => "Done." }, () => runTurnNext(people.owner, "chat", "yes", { conversationId: first.value.conversation_id }))).ok).toBe(true);
}

test("someone seen in the last few minutes coming back is not a walk-in (plan P62)", async () => {
  const { deviceId } = issueDeviceToken(people.owner.id, "robot", "Reachy Mini");
  const start = Date.now() + 60 * MIN;
  const sent = spyOn(notifications, "trigger").mockResolvedValue();
  try {
    await lookAt(deviceId, start);
    expect(addWalkInWatch(people.owner)).not.toBeNull();
    await lookAt(deviceId, start + 3 * MIN);
    expect(notices(sent)).toEqual([]);
    await lookAt(deviceId, start + 12 * MIN);
    expect(notices(sent)).toEqual(["Someone walked in."]);
  } finally { sent.mockRestore(); setSystemTime(); }
});

test("a visitor is told only when asked, and only after two looks minutes apart (plan P66)", async () => {
  const { deviceId } = issueDeviceToken(people.owner.id, "robot", "Reachy Mini");
  const start = Date.now() + 120 * MIN;
  const sent = spyOn(notifications, "trigger").mockResolvedValue();
  try {
    await lookAt(deviceId, start);
    await lookAt(deviceId, start + 3 * MIN);
    expect(notices(sent)).toEqual([]);
    await ask("tell me when a visitor is here");
    await lookAt(deviceId, start + 20 * MIN);
    expect(notices(sent)).toEqual([]);
    await lookAt(deviceId, start + 23 * MIN);
    expect(notices(sent)).toEqual(["Someone I do not recognize is here."]);
  } finally { sent.mockRestore(); setSystemTime(); }
});

test("dozing is told only when asked, after two dozing looks minutes apart, until stopped (plan P66)", async () => {
  __setDozeJudgeForTests(async (caption) => caption.includes("asleep"));
  const { deviceId } = issueDeviceToken(people.owner.id, "robot", "Reachy Mini");
  const start = Date.now() + 240 * MIN;
  const asleep = "A person asleep on a couch.";
  const sent = spyOn(notifications, "trigger").mockResolvedValue();
  try {
    await ask("tell me when someone dozes off");
    const [rule] = listCameraAlertRules();
    await lookAt(deviceId, start, asleep);
    expect(notices(sent)).toEqual([]);
    await lookAt(deviceId, start + 1 * MIN, "A person reading.");
    await lookAt(deviceId, start + 3 * MIN, asleep);
    expect(notices(sent)).toEqual([]);
    await lookAt(deviceId, start + 6 * MIN, asleep);
    expect(notices(sent)).toEqual(["Someone seems to be dozing."]);
    expect(removeWalkInWatch(people.owner, rule!.id)).toBe(true);
    expect(listCameraAlertRules()).toEqual([]);
  } finally { sent.mockRestore(); setSystemTime(); __setDozeJudgeForTests(null); }
});
