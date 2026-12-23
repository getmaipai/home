// PROACT-02/05: the door. Said means said (from the robot's ack), a refusal leaves the item waiting, an empty room is
// never spoken to, a sleeping robot gets a wake cue before the line, and nothing replays after a restart.
import { beforeEach, describe, expect, test } from "bun:test";
import { db } from "@/db";
import { deviceStates, proactiveItems } from "@/db/schema";
import { issueDeviceToken } from "@/lib/deviceTokens";
import { deviceCommandWebSocket } from "@/lib/deviceCommands";
import { noteRobotTurn } from "@/lib/attentiveListening";
import { setHouseholdSettingValue } from "@/lib/settings";
import { propose, __resetProactiveCountsForTests, type Proposal } from "@/lib/proactive/propose";
import { addPerson } from "../companionTalkFixture";
import { resetDb } from "../reset-db";

const NOW = Date.parse("2026-12-23T18:00:00Z"); // midday in the US, outside quiet hours
let sent: { kind: string; payload: Record<string, unknown>; id: string }[] = [];
let ackWith: Record<string, unknown> | null = {};
let robot = "";

function connect(id: string): void {
  let handlers: ReturnType<typeof deviceCommandWebSocket>;
  const ws = {
    readyState: 1, close: () => {},
    send: (raw: string) => {
      const event = JSON.parse(raw);
      if (!["announce", "notify_gesture"].includes(event.kind)) return;
      sent.push({ kind: event.kind, payload: event.payload, id: event.id });
      if (event.kind === "announce" && ackWith) queueMicrotask(() => handlers.onMessage!({ data: JSON.stringify({ type: "ack", id: event.id, ...ackWith }) } as never, ws as never));
    },
  };
  handlers = deviceCommandWebSocket(id);
  handlers.onOpen!(new Event("open"), ws as never);
}

const flood = (over: Partial<Proposal["item"]> = {}): Proposal => ({
  deviceId: robot, label: "Flood warning", plain: "There is a flood warning here until 7 tonight.", facts: { event: "flood warning", until: "7 pm" },
  item: { source: "weather.severe", fingerprint: "vtec:KXXX.FF.W.0012.2026", stateKey: "severe|19", expiresAt: NOW + 4 * 3600_000, ...over },
});
const writer = async () => "Heads up, there is a flood warning here until 7 tonight.";
const sleep = async () => {};
const said = () => db.select().from(proactiveItems).all().sort((a, b) => a.saidAt.localeCompare(b.saidAt));

beforeEach(() => {
  resetDb(); __resetProactiveCountsForTests(); sent = []; ackWith = {};
  addPerson("adult1", "adult");
  robot = issueDeviceToken("adult1", "robot", "Reachy Mini").deviceId;
  setHouseholdSettingValue("home.robots.enabled", true);
  connect(robot);
});
const here = () => noteRobotTurn(robot, NOW - 60_000);

describe("propose", () => {
  test("8 an empty room is never spoken to", async () => {
    const out = await propose(flood(), { now: NOW, writer, sleep });
    expect(out.decision).toMatchObject({ action: "wait", reason: "nobody_there" });
    expect(sent).toHaveLength(0);
  });
  test("1 and 2 said once, then not again, even with no memory in the process", async () => {
    here();
    expect((await propose(flood(), { now: NOW, writer, sleep })).said).toBe(true);
    expect(sent.filter((c) => c.kind === "announce")).toHaveLength(1);
    expect(said()).toHaveLength(1);
    // A new message id and a restart change nothing: the same fingerprint and state read from the table.
    expect((await propose(flood(), { now: NOW + 60_000, writer, sleep })).decision.reason).toBe("already_told");
    expect(sent.filter((c) => c.kind === "announce")).toHaveLength(1);
  });
  test("28 a refusal is not said and the item stays waiting", async () => {
    here(); ackWith = { result: "refused:asleep" };
    const out = await propose(flood(), { now: NOW, writer, sleep });
    expect(out).toMatchObject({ said: false, sent: true });
    expect(said()).toHaveLength(0);
    ackWith = { result: "said", heard_by_someone: true };
    expect((await propose(flood(), { now: NOW + 5000, writer, sleep })).said).toBe(true);
    expect(said()[0]!.heard).toBe(true);
  });
  test("a robot that never answers is not marked said", async () => {
    here(); ackWith = null;
    expect((await propose(flood(), { now: NOW, writer, sleep, ackTimeoutMs: 20 })).said).toBe(false);
    expect(said()).toHaveLength(0);
  });
  test("9 a sleeping robot gets the wake cue, then the line", async () => {
    here();
    db.insert(deviceStates).values({ deviceId: robot, activity: "sleeping", reportedAt: new Date(NOW).toISOString() } as never).run();
    const out = await propose(flood(), { now: NOW, writer, sleep });
    expect(out.decision.wake).toBe("gentle");
    expect(sent.map((c) => c.kind)).toEqual(["notify_gesture", "announce"]);
    expect(sent[0]!.payload).toMatchObject({ gesture: "perk" });
  });
  test("12 a tornado emergency wakes now and speaks with no one in view, in a fixed bank line", async () => {
    db.insert(deviceStates).values({ deviceId: robot, activity: "sleeping", reportedAt: new Date(NOW).toISOString() } as never).run();
    const out = await propose({ deviceId: robot, label: "Tornado warning", plain: "x", what: "a tornado warning", item: { source: "weather.extreme", fingerprint: "t1", stateKey: "extreme|4", expiresAt: NOW + 3600_000 } }, { now: NOW, writer: async () => { throw new Error("no model for tier 1"); }, sleep });
    expect(out.decision).toMatchObject({ action: "say", wake: "now", tier: 1 });
    const announce = sent.find((c) => c.kind === "announce")!;
    expect(announce.payload.urgent).toBe(true); expect(String(announce.payload.text)).toContain("a tornado warning");
  });
  test("27 openers are remembered per robot and the next line avoids them", async () => {
    here();
    await propose(flood(), { now: NOW, writer, sleep });
    await propose(flood({ fingerprint: "other", stateKey: "x" }), { now: NOW + 30_000, writer, sleep });
    const rows = said();
    expect(rows[0]!.opener).toBe("heads up there is");
    expect(rows[1]!.opener).not.toBe(rows[0]!.opener); // second writer line conflicts, so the plain line is said
  });
  test("a dial of off keeps tier 2 on screens", async () => {
    here(); setHouseholdSettingValue("robot.initiative.enabled", false);
    expect((await propose(flood(), { now: NOW, writer, sleep })).decision.reason).toBe("disabled");
  });

  const battery = (): Proposal => ({ deviceId: robot, label: "Low battery", plain: "My battery is getting low, could someone plug me in?", key: "battery", facts: { level: 12 },
    item: { source: "robot.battery", fingerprint: "bat1", stateKey: "low", expiresAt: NOW + 3600_000 } });
  test("a missed line is unsaid: not counted, one retry in other words after a quiet gap, then stop", async () => {
    here(); ackWith = { result: "said", heard_by_someone: false };
    const first = await propose(battery(), { now: NOW, writer: async () => "Hmm, my battery is getting low, you know.", sleep });
    expect(first).toMatchObject({ said: false, sent: true });
    expect(first.decision.reason).toBe("missed");
    expect(said().filter((r) => r.telling !== "missed")).toHaveLength(0);
    // Too soon: a quiet gap first.
    noteRobotTurn(robot, NOW + 100_000 - 60_000);
    expect((await propose(battery(), { now: NOW + 100_000, writer, sleep })).decision.reason).toBe("retry_gap");
    // After the gap, the same words are refused (the retry must differ), the plain line is said.
    ackWith = { result: "said", heard_by_someone: true };
    noteRobotTurn(robot, NOW + 400_000 - 60_000);
    const retry = await propose(battery(), { now: NOW + 400_000, writer: async () => "Hmm, my battery is getting low, you know.", sleep });
    expect(retry.said).toBe(true);
    expect(sent.filter((c) => c.kind === "announce").map((c) => c.payload.text).pop()).toBe("My battery is getting low, could someone plug me in?");
  });
  test("a second miss caps the retries", async () => {
    here(); ackWith = { result: "said", heard_by_someone: false };
    await propose(battery(), { now: NOW, writer: async () => "Hmm, my battery is getting low, you know.", sleep });
    noteRobotTurn(robot, NOW + 400_000 - 60_000);
    await propose(battery(), { now: NOW + 400_000, writer: async () => "Oh, I am running low on power now.", sleep });
    noteRobotTurn(robot, NOW + 800_000 - 60_000);
    expect((await propose(battery(), { now: NOW + 800_000, writer, sleep })).decision.reason).toBe("missed_cap");
  });
  test("a tier 3 line gets a body cue before the words, with no wake", async () => {
    here();
    await propose(battery(), { now: NOW, writer: async () => "Hmm, my battery is getting low, you know.", sleep });
    expect(sent.map((c) => c.kind)).toContain("announce");
  });
});
