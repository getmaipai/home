// WAKE-FIRST: speech implies awake. Home asks a sleeping body to wake in the announce itself, reads the body's answer
// (`said` or `refused:<reason>`), retries a failed wake on the same body once, then tries another body, and never
// counts a self-voice signal as a person hearing or confirming the line.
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

const NOW = Date.parse("2026-12-23T18:00:00Z");
let sent: { device: string; kind: string; payload: Record<string, unknown> }[] = [];
let answers: Record<string, (Record<string, unknown> | null)[]> = {};
let first = ""; let second = "";

function connect(id: string): void {
  let handlers: ReturnType<typeof deviceCommandWebSocket>;
  const ws = {
    readyState: 1, close: () => {},
    send: (raw: string) => {
      const event = JSON.parse(raw);
      if (!["announce", "notify_gesture"].includes(event.kind)) return;
      sent.push({ device: id, kind: event.kind, payload: event.payload });
      if (event.kind !== "announce") return;
      const next = (answers[id] ?? [{ result: "said", heard_by_someone: true }]).shift();
      if (next) queueMicrotask(() => handlers.onMessage!({ data: JSON.stringify({ type: "ack", id: event.id, ...next }) } as never, ws as never));
    },
  };
  handlers = deviceCommandWebSocket(id);
  handlers.onOpen!(new Event("open"), ws as never);
}
const flood = (device: string): Proposal => ({
  deviceId: device, label: "Flood warning", plain: "There is a flood warning here until 7 tonight.", facts: { event: "flood warning" },
  item: { source: "weather.severe", fingerprint: "vtec:KXXX.FF.W.0099.2026", stateKey: "severe|19", expiresAt: NOW + 4 * 3600_000 },
});
const writer = async () => "Heads up, there is a flood warning here until 7 tonight.";
const sleep = async () => {};
const announces = (device?: string) => sent.filter((c) => c.kind === "announce" && (!device || c.device === device));
const rows = () => db.select().from(proactiveItems).all();

beforeEach(() => {
  resetDb(); __resetProactiveCountsForTests(); sent = []; answers = {};
  addPerson("adult1", "adult");
  first = issueDeviceToken("adult1", "robot", "Reachy Mini").deviceId;
  second = issueDeviceToken("adult1", "robot", "StackChan").deviceId;
  setHouseholdSettingValue("home.robots.enabled", true);
  connect(first); connect(second);
  noteRobotTurn(first, NOW - 60_000);
});

describe("wake first", () => {
  test("a sleeping body is asked to wake in the announce itself", async () => {
    db.insert(deviceStates).values({ deviceId: first, activity: "sleeping", reportedAt: new Date(NOW).toISOString() } as never).run();
    await propose(flood(first), { now: NOW, writer, sleep });
    expect(announces(first)[0]!.payload.wake).toBe("soft");
  });
  test("a failed wake is retried once on the same body, then said", async () => {
    answers[first] = [{ result: "refused:wake_failed" }, { result: "said", heard_by_someone: true }];
    const out = await propose(flood(first), { now: NOW, writer, sleep });
    expect(out.said).toBe(true);
    expect(announces(first)).toHaveLength(2);
  });
  test("two failed wakes fall to another body of the same person", async () => {
    answers[first] = [{ result: "refused:wake_failed" }, { result: "refused:wake_failed" }];
    answers[second] = [{ result: "said", heard_by_someone: true }];
    const out = await propose(flood(first), { now: NOW, writer, sleep });
    expect(out.said).toBe(true);
    expect(announces(second)).toHaveLength(1);
  });
  test("every body refusing leaves the item unsaid, kept in the ledger as missed, with the reason code", async () => {
    answers[first] = [{ result: "refused:wake_failed" }, { result: "refused:wake_failed" }];
    answers[second] = [{ result: "refused:busy" }, { result: "refused:busy" }];
    const out = await propose(flood(first), { now: NOW, writer, sleep });
    expect(out).toMatchObject({ said: false });
    expect(out.decision.reason).toBe("busy");   // the last body's reason code
    expect(rows().every((r) => r.telling === "missed")).toBe(true);
  });
  test("a policy refusal (quiet hours, muted) is final: no retry, no other body", async () => {
    answers[first] = [{ result: "refused:quiet_hours" }];
    const out = await propose(flood(first), { now: NOW, writer, sleep });
    expect(out.said).toBe(false);
    expect(sent.filter((c) => c.kind === "announce")).toHaveLength(1);
  });
  test("an answer inside the ack state (the shared bot channel) is read the same way", async () => {
    answers[first] = [{ state: { status: "delivered", result: "refused:quiet_hours" } } as never];
    const out = await propose(flood(first), { now: NOW, writer, sleep });
    expect(out.said).toBe(false);
    expect(out.decision.reason).toBe("quiet_hours");
  });
  test("a self-voice answer is said but never counts as heard or confirmed", async () => {
    answers[first] = [{ result: "said", heard_by_someone: true, self_voice: true }];
    const out = await propose(flood(first), { now: NOW, writer, sleep });
    expect(out.said).toBe(true);
    const row = rows()[0]!;
    expect(row.heard).toBe(false);
    expect(row.acknowledgedAt).toBeNull();
  });
});
