import { afterEach, expect, test } from "bun:test";
import { createCodingSession } from "@/lib/codingSessions";
import { createTurnHost, __resetBridgeForTests } from "@/lib/codingBridge";
import { __resetDeviceCommandsForTests, deviceCommandWebSocket } from "@/lib/deviceCommands";
import { issueDeviceToken } from "@/lib/deviceTokens";
import { setHouseholdSettingValue } from "@/lib/settings";
import { input, owner, settled, startRig } from "./codingRig";

let rig: ReturnType<typeof startRig>;
afterEach(() => { __resetBridgeForTests(); __resetDeviceCommandsForTests(); rig?.restore(); });

test("an approval card sends the owner's robot one silent cue (plan P68)", async () => {
  rig = startRig();
  const who = owner();
  setHouseholdSettingValue("home.robots.enabled", true);
  const { deviceId } = issueDeviceToken(who.id, "robot", "Rivet");
  const sent: string[] = [];
  const socket = { readyState: 1, send: (data: string) => { sent.push(data); return 1; }, close: () => undefined };
  deviceCommandWebSocket(deviceId).onOpen!(new Event("open"), socket as never);
  const session = createCodingSession(who, input({ mode: "ask" }) as never);
  const abort = new AbortController();
  const host = createTurnHost({ sessionId: session.id, personId: who.id, signal: abort.signal });
  const answer = host.permit({ effect: "command", detail: { command: "curl https://example.com" } } as never);
  await settled();
  const cues = sent.filter((line) => line.includes("notify_gesture"));
  expect(cues).toHaveLength(1);
  expect(cues[0]).toContain("perk");
  abort.abort();
  await answer;
});
