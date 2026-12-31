// Two people talking to each other, neither to the robot: it says nothing by itself until a real pause.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { db } from "@/db";
import { devices, people } from "@/db/schema";
import { attentionFor, clearAttentionStates } from "@/lib/attentiveListening";
import { makeAddressedGate } from "@/lib/robotAddressedGate";
import { clearPeopleTalking, peopleTalking } from "@/lib/robotPeopleTalking";
import { offerHold } from "@/lib/robotOffers";
import { setHouseholdSettingValue, setValue } from "@/lib/settings";
import { ROBOT_ADDRESSED_KEY } from "@/settings/robotAddressedKeys";
import type { PersonRow } from "@/types";

const DEVICE = "device-people-talking";
const owner = { id: "person-sage-pt", role: "owner", displayName: "Sage" } as PersonRow;
const START = Date.parse("2026-06-10T14:00:00.000Z");
const stamp = new Date(START).toISOString();
db.insert(people).values({ id: owner.id, displayName: "Sage", role: "owner", avatarSeed: owner.id, source: "test", createdAt: stamp, updatedAt: stamp, hlc: "1:0:test" } as never).onConflictDoNothing().run();
db.insert(devices).values({ id: DEVICE, kind: "robot", name: "Rivet", area: null, capabilities: "[]", personId: owner.id, offlineScope: "[]", watermarks: "{}", lastSeenAt: stamp, offlineNotifiedAt: null, createdAt: stamp, updatedAt: stamp, hlc: "1:0:test" } as never).onConflictDoNothing().run();

const frame = { facing: "toward" as const, distance_m: 1.2, face_count: 2 };
let nowMs = START;

beforeEach(() => {
  clearAttentionStates();
  clearPeopleTalking();
  setHouseholdSettingValue("household.quiet_hours.from", "00:00");
  setHouseholdSettingValue("household.quiet_hours.to", "00:01");
  for (const [key, value] of [[ROBOT_ADDRESSED_KEY, true], ["robot.attentive.enabled", true]] as const) expect(setValue(owner, `device:${DEVICE}`, key, value as never).ok).toBe(true);
});
afterEach(() => { clearAttentionStates(); clearPeopleTalking(); });

async function talk(directions: number[], texts: string[]) {
  const gate = makeAddressedGate({ deviceId: DEVICE, names: () => ["Rivet"], now: () => nowMs, log: () => {}, judge: async () => ({ style: "conversation", could_be_for_me: "no", name_use: "none" }) });
  for (let i = 0; i < 12; i += 1) {
    nowMs = START + i * 5000;
    await gate.decide({ text: texts[i % texts.length]!, directionRad: directions[i % directions.length]! });
  }
  return gate;
}

describe("people talking to each other (plan P34)", () => {
  test("60 s of two alternating voices with no address: no unprompted line (plan P34)", async () => {
    await talk([0.2, 2.4], ["we should paint the fence", "not this weekend though"]);
    expect(attentionFor(DEVICE, frame, nowMs + 2000)).toEqual({ speak: false, reason: "side_talk" });
  });

  test("no unprompted offer is sent while they talk (plan P34)", async () => {
    await talk([0.2, 2.4], ["we should paint the fence", "not this weekend though"]);
    expect(setValue(owner, `device:${DEVICE}`, "robot.initiative.allowed_here", true as never).ok).toBe(true);
    const offer = { provenance: "task:watch", personId: owner.id, tier: 1, snoozedUntil: null } as never;
    expect(offerHold(offer, DEVICE, new Date(nowMs + 2000))).toBe("people_talking");
    expect(offerHold(offer, DEVICE, new Date(nowMs + 20_000))).not.toBe("people_talking");
  });

  test("after a real pause the robot may speak again (plan P34)", async () => {
    await talk([0.2, 2.4], ["we should paint the fence", "not this weekend though"]);
    expect(peopleTalking(DEVICE, nowMs + 20_000)).toBe(false);
    expect(attentionFor(DEVICE, frame, nowMs + 20_000).speak).toBe(true);
  });

  test("one voice alone is not people talking to each other (plan P34)", async () => {
    await talk([0.2], ["we should paint the fence"]);
    expect(peopleTalking(DEVICE, nowMs + 2000)).toBe(false);
  });

  test("a line to the robot ends the side talk (plan P34)", async () => {
    const gate = await talk([0.2, 2.4], ["we should paint the fence", "not this weekend though"]);
    nowMs += 3000;
    await gate.decide({ text: "Rivet, what time is it?", directionRad: 0.2 });
    expect(peopleTalking(DEVICE, nowMs + 1000)).toBe(false);
  });
});
