// The reply model may say an overheard line was not for the robot: then nothing is said or kept. Crisis words are never declined.
import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { count } from "drizzle-orm";
import { db } from "@/db";
import { devices, memoryRecords, people } from "@/db/schema";
import * as attentive from "@/lib/attentiveListening";
import { makeDuplexDeps } from "@/lib/duplexDeps";
import type { AddressedJudge } from "@/lib/robotAddressed";
import { __resetTurnTraceForTests, beginTurnTrace, timelineFile } from "@/lib/robotTurnTrace";
import { setHouseholdSettingValue, setValue } from "@/lib/settings";
import * as stack from "@/lib/stackEngine";
import { ROBOT_ADDRESSED_KEY } from "@/settings/robotAddressedKeys";
import { TURN_TRACE_KEY } from "@/settings/diagnosticKeys";
import { evidenceSamples } from "./fixtures/robotAddressedScript";
import type { PersonRow } from "@/types";

const DEVICE = "device-overheard-decline";
const owner = { id: "person-juniper-od", role: "owner", displayName: "Juniper" } as PersonRow;
const now = new Date().toISOString();
db.insert(people).values({ id: owner.id, displayName: "Juniper", role: "owner", avatarSeed: owner.id, source: "test", createdAt: now, updatedAt: now, hlc: "1:0:test" } as never).onConflictDoNothing().run();
db.insert(devices).values({ id: DEVICE, kind: "robot", name: "Rivet", area: null, capabilities: "[]", personId: owner.id, offlineScope: "[]", watermarks: "{}", lastSeenAt: now, offlineNotifiedAt: null, createdAt: now, updatedAt: now, hlc: "1:0:test" } as never).onConflictDoNothing().run();

const yes: AddressedJudge = async () => ({ style: "conversation", could_be_for_me: "yes", name_use: "none" });
const spies: Array<{ mockRestore(): void }> = [];
const memories = () => db.select({ n: count() }).from(memoryRecords).get()!.n;

beforeEach(() => {
  __resetTurnTraceForTests();
  setHouseholdSettingValue(TURN_TRACE_KEY, true);
  expect(setValue(owner, `device:${DEVICE}`, ROBOT_ADDRESSED_KEY, true as never).ok).toBe(true);
  spies.push(spyOn(attentive, "overheardSilenceReason").mockReturnValue(null));
  spies.push(spyOn(stack, "getStackClient").mockReturnValue({ speakerEmbedding: async () => ({ data: { embedding: [1, 0, 0] } }) } as never));
});
afterEach(() => { spies.splice(0).forEach((s) => s.mockRestore()); setHouseholdSettingValue(TURN_TRACE_KEY, false); __resetTurnTraceForTests(); });

async function clip(text: string, decline: (input: { text: string }) => Promise<boolean>) {
  const deps = makeDuplexDeps(owner, (() => Promise.resolve({ ok: false })) as never, DEVICE, undefined, { judge: yes, decline });
  const id = beginTurnTrace();
  const result = await deps.safetyFirstGate!({ text, clip: new Float32Array(16000), traceId: id, evidence: evidenceSamples("face"), evidenceAgeS: [0, 0, 0, 0, 0, 0, 0, 0], overheard: { secondsBeforeLook: 2 } });
  await new Promise<void>((r) => setTimeout(r, 40));
  return { result, trace: existsSync(timelineFile()) ? readFileSync(timelineFile(), "utf8") : "" };
}
const outcome = (result: unknown) => (typeof result === "string" ? result : (result as { action: string }).action);

describe("the reply model may decline overheard speech (plan P35)", () => {
  test("declined: nothing is spoken or stored (plan P35)", async () => {
    const before = memories();
    const { result, trace } = await clip("where did you put the blue ladder", async () => true);
    expect(outcome(result)).toBe("drop");
    expect(memories()).toBe(before);
    expect(trace).not.toContain("blue ladder");
  });

  test("not declined: answered as before (plan P35)", async () => {
    expect(outcome((await clip("what day is it today", async () => false)).result)).toBe("allow");
  });

  test("a failed check never silences the robot (plan P35)", async () => {
    expect(outcome((await clip("what day is it today", async () => { throw new Error("model down"); })).result)).toBe("allow");
  });

  test("crisis words are never put to the check (plan P35)", async () => {
    let asked = 0;
    await clip("I want to kill myself tonight", async () => { asked += 1; return true; });
    expect(asked).toBe(0);
  });
});
