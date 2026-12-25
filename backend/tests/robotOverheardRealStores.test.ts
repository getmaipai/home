// SOFT-WORD-01 review round 2: the real stores, no spies on what they keep. A kept clip not meant for the robot teaches nothing (no guest met,
// no memory record, no words in the trace); the same words addressed to the robot are kept as for a live line.
import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { count } from "drizzle-orm";
import { db } from "@/db";
import { devices, memoryRecords, people } from "@/db/schema";
import * as attentive from "@/lib/attentiveListening";
import { makeDuplexDeps } from "@/lib/duplexDeps";
import { LEARN_AT_HOME_KEY } from "@/lib/perception/meetVoice";
import type { AddressedJudge } from "@/lib/robotAddressed";
import { __resetTurnTraceForTests, beginTurnTrace, timelineFile } from "@/lib/robotTurnTrace";
import { setHouseholdSettingValue, setValue } from "@/lib/settings";
import * as stack from "@/lib/stackEngine";
import { ROBOT_ADDRESSED_KEY } from "@/settings/robotAddressedKeys";
import { TURN_TRACE_KEY } from "@/settings/diagnosticKeys";
import { evidenceSamples } from "./fixtures/robotAddressedScript";
import type { PersonRow } from "@/types";

const DEVICE = "device-overheard-real";
const owner = { id: "person-marlow-rs", role: "owner", displayName: "Marlow" } as PersonRow;
const now = new Date().toISOString();
db.insert(people).values({ id: owner.id, displayName: "Marlow", role: "owner", avatarSeed: owner.id, source: "test", createdAt: now, updatedAt: now, hlc: "1:0:test" } as never).onConflictDoNothing().run();
db.insert(devices).values({ id: DEVICE, kind: "robot", name: "Rivet", area: null, capabilities: "[]", personId: owner.id, offlineScope: "[]", watermarks: "{}", lastSeenAt: now, offlineNotifiedAt: null, createdAt: now, updatedAt: now, hlc: "1:0:test" } as never).onConflictDoNothing().run();

const judge = (could: "yes" | "no", nameUse: "to" | "about"): AddressedJudge => async () => ({ style: "conversation", could_be_for_me: could, name_use: nameUse });
const spies: Array<{ mockRestore(): void }> = [];
const guests = () => db.select({ n: count() }).from(people).get()!.n;
const memories = () => db.select({ n: count() }).from(memoryRecords).get()!.n;

beforeEach(() => {
  __resetTurnTraceForTests();
  setHouseholdSettingValue(TURN_TRACE_KEY, true);
  setHouseholdSettingValue(LEARN_AT_HOME_KEY, true);
  for (const [key, value] of [[ROBOT_ADDRESSED_KEY, true], ["robot.wake.soft_word", true], ["robot.controls", "adult"]] as const) expect(setValue(owner, `device:${DEVICE}`, key, value as never).ok).toBe(true);
  spies.push(spyOn(attentive, "overheardSilenceReason").mockReturnValue(null));
  spies.push(spyOn(stack, "getStackClient").mockReturnValue({ speakerEmbedding: async () => ({ data: { embedding: [1, 0, 0] } }) } as never));
});
afterEach(() => { spies.splice(0).forEach((s) => s.mockRestore()); setHouseholdSettingValue(TURN_TRACE_KEY, false); setHouseholdSettingValue(LEARN_AT_HOME_KEY, false); __resetTurnTraceForTests(); });

async function clip(text: string, j: AddressedJudge, woke?: "soft_word") {
  const deps = makeDuplexDeps(owner, (() => Promise.resolve({ ok: false })) as never, DEVICE, undefined, { judge: j });
  const id = beginTurnTrace();
  const result = await deps.safetyFirstGate!({ text, clip: new Float32Array(16000), traceId: id, evidence: evidenceSamples("face"), evidenceAgeS: [0, 0, 0, 0, 0, 0, 0, 0], overheard: { secondsBeforeLook: 2, ...(woke ? { woke } : {}) } });
  await new Promise<void>((r) => setTimeout(r, 40));
  return { result, trace: existsSync(timelineFile()) ? readFileSync(timelineFile(), "utf8") : "" };
}

describe("a kept clip teaches the real stores nothing unless it was addressed to the robot", () => {
  for (const woke of ["soft_word", undefined] as const) {
    test(`${woke ?? "look wake"}: a naming line and a lasting fact in an unaddressed clip add no guest, no memory and no words`, async () => {
      const before = { guests: guests(), memories: memories() };
      const { result, trace } = await clip("Rivet is so annoying. My name is Zed and I am allergic to peanuts", judge("no", "about"), woke);
      expect(result).not.toBe("allow");
      expect(guests()).toBe(before.guests);
      expect(memories()).toBe(before.memories);
      expect(trace).not.toContain("peanuts");
    });
  }

  test("addressed to the robot, the words are kept in the trace, as for a live line", async () => {
    const { result, trace } = await clip("Rivet, my name is Zed", judge("yes", "to"), "soft_word");
    expect(result).toBe("allow");
    expect(trace).toContain("my name is Zed");
  });
});
