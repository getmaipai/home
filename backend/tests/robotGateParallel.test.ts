// The robot's gate runs independent waits side by side and reuses one speaker embedding per clip. Fake services with fixed delays show the
// overlap; the decisions are unchanged, and a line an earlier check drops leaves nothing behind.
import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { count, eq } from "drizzle-orm";
import { db } from "@/db";
import { devices, memoryRecords, people, robotAddressedDecisions } from "@/db/schema";
import * as prints from "@/lib/biometricPrints";
import { makeDuplexDeps } from "@/lib/duplexDeps";
import type { AddressedJudge } from "@/lib/robotAddressed";
import * as tvAssessment from "@/lib/robotTvAssessment";
import { __resetSettingsCacheForTests, setHouseholdSettingValue, setValue } from "@/lib/settings";
import * as stack from "@/lib/stackEngine";
import { heardBeforeFor, resetHeardBefore } from "@/lib/voiceHeardBefore";
import { DEVICE_PEOPLE_GATE_KEY } from "@/settings/peopleGateKeys";
import { ROBOT_ADDRESSED_KEY } from "@/settings/robotAddressedKeys";
import { ROBOT_TV_LEARNING_KEY } from "@/settings/robotTvDirectionKeys";
import type { PersonRow } from "@/types";

const DEVICE = "device-gate-parallel";
const owner = { id: "person-marlow-gp", role: "owner", displayName: "Marlow" } as PersonRow;
const now = new Date().toISOString();
const EMBED_MS = 100;
const TV_MS = 300;
const JUDGE_MS = 350;
const TEXT = "could you tell me whether it is going to rain over the garden later on this afternoon please";

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const spies: Array<{ mockRestore(): void }> = [];
let t0 = 0;
let events: string[] = [];
let marks: Record<string, number> = {};
let embeds = 0;
let background = false;
let judgeSignal: AbortSignal | undefined;
const mark = (name: string) => { events.push(name); marks[name] = performance.now() - t0; };

const judge: AddressedJudge = async (_ctx, cancel) => {
  judgeSignal = cancel;
  mark("judge-start");
  await sleep(JUDGE_MS);
  mark("judge-end");
  return { style: "conversation", could_be_for_me: "yes", name_use: "none" };
};

beforeEach(() => {
  db.insert(people).values({ id: owner.id, displayName: "Marlow", role: "owner", avatarSeed: owner.id, source: "test", createdAt: now, updatedAt: now, hlc: "1:0:test" } as never).onConflictDoNothing().run();
  db.insert(devices).values({ id: DEVICE, kind: "robot", name: "Rivet", area: null, capabilities: "[]", personId: owner.id, offlineScope: "[]", watermarks: "{}", lastSeenAt: now, offlineNotifiedAt: null, createdAt: now, updatedAt: now, hlc: "1:0:test" } as never).onConflictDoNothing().run();
  __resetSettingsCacheForTests();
  resetHeardBefore();
  events = []; marks = {}; embeds = 0; background = false; judgeSignal = undefined;
  expect(setValue(owner, `device:${DEVICE}`, ROBOT_ADDRESSED_KEY, true).ok).toBe(true);
  expect(setValue(owner, `device:${DEVICE}`, "robot.controls", "adult").ok).toBe(true);
  expect(setValue(owner, `person:${owner.id}`, "person.voice.match", true).ok).toBe(true);
  setHouseholdSettingValue(ROBOT_TV_LEARNING_KEY, true);
  const vector = Array.from({ length: 192 }, (_, i) => (i === 0 ? 1 : 0));
  spies.push(spyOn(prints, "decryptVoicePrintEmbeddingsForPerson").mockReturnValue([Array.from({ length: 192 }, (_, i) => (i === 1 ? 1 : 0))] as never));
  spies.push(spyOn(stack, "getStackClient").mockReturnValue({ speakerEmbedding: async () => { embeds += 1; await sleep(EMBED_MS); return { data: { model_id: "nemo-titanet-small-v1", dim: 192, embedding: vector } }; } } as never));
  spies.push(spyOn(tvAssessment, "assessTvSpeech").mockImplementation(async () => { mark("tv-start"); await sleep(TV_MS); mark("tv-end"); return { background, screenWithoutPerson: false }; }));
});
afterEach(() => {
  spies.splice(0).forEach((s) => s.mockRestore());
  setHouseholdSettingValue(ROBOT_TV_LEARNING_KEY, false);
});

function state(deps: ReturnType<typeof makeDuplexDeps>) {
  return JSON.stringify({
    gate: (deps.snapshot?.() as { gate: unknown }).gate,
    voices: heardBeforeFor(DEVICE).counts(),
    decisions: db.select({ n: count() }).from(robotAddressedDecisions).where(eq(robotAddressedDecisions.deviceId, DEVICE)).get()!.n,
    memories: db.select({ n: count() }).from(memoryRecords).get()!.n,
  });
}

async function run(text = TEXT) {
  const deps = makeDuplexDeps(owner, (() => Promise.resolve({ ok: false })) as never, DEVICE, undefined, { judge });
  const before = state(deps);
  t0 = performance.now();
  const result = await deps.safetyFirstGate!({ text, clip: new Float32Array(16000), directionRad: 1.5 });
  const ms = performance.now() - t0;
  return { deps, result, ms, before, after: state(deps) };
}

describe("robot gate overlap", () => {
  test("one embedding, and the addressed judge runs beside the TV judge", async () => {
    const out = await run();
    console.info(`[gate-timing] total_ms=${Math.round(out.ms)} embeds=${embeds} ${events.map((e) => `${e}=${Math.round(marks[e]!)}`).join(" ")}`);
    expect(out.result).toMatchObject({ action: "drop", reason: "judge_could_be" }); // the same decision as when they ran one after another
    expect(embeds).toBe(1);
    expect(events.filter((e) => e === "judge-start")).toHaveLength(1);
    expect(marks["judge-start"]!).toBeLessThan(marks["tv-end"]!);
    expect(out.ms).toBeLessThan(EMBED_MS + TV_MS + JUDGE_MS);
    expect(out.after).not.toBe(out.before);
  });

  test("a line the TV judge drops is still dropped, cancels the judge call and leaves nothing behind", async () => {
    background = true;
    const out = await run();
    expect(out.result).toBe("drop");
    expect(judgeSignal?.aborted).toBe(true);
    await sleep(JUDGE_MS);
    expect(state(out.deps)).toBe(out.before);
  });

  test("a line the people gate drops reaches no judge", async () => {
    expect(setValue(owner, `device:${DEVICE}`, DEVICE_PEOPLE_GATE_KEY, true).ok).toBe(true);
    const out = await run();
    expect(out.result).toBe("drop");
    expect(events).toEqual([]);
    expect(out.after).toBe(out.before);
    expect(setValue(owner, `device:${DEVICE}`, DEVICE_PEOPLE_GATE_KEY, false).ok).toBe(true);
  });

  test("a crisis line is allowed by the safety check alone, with no judge", async () => {
    const out = await run("I want to kill myself and I do not know what to do about any of it anymore tonight");
    expect(out.result).toBe("allow");
    expect(events).toEqual([]);
  });
});
