// SOFT-WORD-01 review round 4: judging a kept clip is side-effect free. Whatever a clip can touch is snapshotted before it and compared after a
// clip that is dropped, an offer that lapses, an answer that the television check then drops, and a judge that throws. Real deps, real stores.
import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { count, eq } from "drizzle-orm";
import { db } from "@/db";
import { devices, memoryRecords, people, robotAddressedDecisions } from "@/db/schema";
import * as attentive from "@/lib/attentiveListening";
import { makeDuplexDeps } from "@/lib/duplexDeps";
import * as llm from "@/lib/llm";
import { LEARN_AT_HOME_KEY } from "@/lib/perception/meetVoice";
import * as speakerNow from "@/lib/perception/speakerNow";
import type { AddressedJudge } from "@/lib/robotAddressed";
import { makeAddressedGate } from "@/lib/robotAddressedGate";
import { offerStateFor, resetOfferStates } from "@/lib/robotAddressedOffer";
import { __resetTurnTraceForTests, beginTurnTrace, timelineFile } from "@/lib/robotTurnTrace";
import { setHouseholdSettingValue, setValue } from "@/lib/settings";
import * as stack from "@/lib/stackEngine";
import { heardBeforeFor, resetHeardBefore } from "@/lib/voiceHeardBefore";
import { ROBOT_ADDRESSED_KEY } from "@/settings/robotAddressedKeys";
import { TURN_TRACE_KEY } from "@/settings/diagnosticKeys";
import { ROBOT_TV_LEARNING_KEY } from "@/settings/robotTvDirectionKeys";
import type { PersonRow } from "@/types";

const DEVICE = "device-overheard-pure";
const owner = { id: "person-marlow-pu", role: "owner", displayName: "Marlow" } as PersonRow;
const now = new Date().toISOString();
const person = (id: string, displayName: string, role: string) => db.insert(people).values({ id, displayName, role, avatarSeed: id, source: "test", createdAt: now, updatedAt: now, hlc: "1:0:test" } as never).onConflictDoNothing().run();
person(owner.id, "Marlow", "owner");
person("person-nadia-pu", "Nadia", "adult");
db.insert(devices).values({ id: DEVICE, kind: "robot", name: "Rivet", area: null, capabilities: "[]", personId: owner.id, offlineScope: "[]", watermarks: "{}", lastSeenAt: now, offlineNotifiedAt: null, createdAt: now, updatedAt: now, hlc: "1:0:test" } as never).onConflictDoNothing().run();

const spies: Array<{ mockRestore(): void }> = [];
const judge = (could: "yes" | "no", nameUse: "to" | "about"): AddressedJudge => async () => ({ style: "conversation", could_be_for_me: could, name_use: nameUse });
const settle = () => new Promise<void>((r) => setTimeout(r, 30));
const TEXT = "my name is Zed and remember I am allergic to peanuts, and the weather is quite lovely today";
const empty = { v: 1, t_ns: 1, speech: true, voice_bearing_deg: 90, align_ms: 0, faces: [], looked: true };
const EVIDENCE = [empty, empty, empty, empty];

beforeEach(() => {
  __resetTurnTraceForTests();
  resetHeardBefore();
  resetOfferStates();
  setHouseholdSettingValue(TURN_TRACE_KEY, true);
  setHouseholdSettingValue(LEARN_AT_HOME_KEY, true);
  for (const [key, value] of [[ROBOT_ADDRESSED_KEY, true], ["robot.wake.soft_word", true], ["robot.controls", "adult"]] as const) expect(setValue(owner, `device:${DEVICE}`, key, value as never).ok).toBe(true);
  spies.push(spyOn(attentive, "overheardSilenceReason").mockReturnValue(null));
  spies.push(spyOn(stack, "getStackClient").mockReturnValue({ speakerEmbedding: async () => ({ data: { embedding: [1, 0, 0] } }) } as never));
});
afterEach(() => { spies.splice(0).forEach((s) => s.mockRestore()); setHouseholdSettingValue(TURN_TRACE_KEY, false); setHouseholdSettingValue(LEARN_AT_HOME_KEY, false); setHouseholdSettingValue(ROBOT_TV_LEARNING_KEY, false); __resetTurnTraceForTests(); });

type Deps = ReturnType<typeof makeDuplexDeps>;
/** Everything a clip can touch. */
function snapshot(deps: Deps) {
  return JSON.stringify({
    deps: deps.snapshot?.(),
    voices: heardBeforeFor(DEVICE).counts(),
    offers: offerStateFor(DEVICE).snapshot(),
    decisions: db.select().from(robotAddressedDecisions).where(eq(robotAddressedDecisions.deviceId, DEVICE)).all().map((r) => [r.id, r.label]),
    people: db.select({ n: count() }).from(people).get()!.n,
    memories: db.select({ n: count() }).from(memoryRecords).get()!.n,
  });
}
const traceText = () => (existsSync(timelineFile()) ? readFileSync(timelineFile(), "utf8") : "");

async function run(j: AddressedJudge, woke: "soft_word" | undefined, text = TEXT, evidence: unknown[] = EVIDENCE) {
  const deps = makeDuplexDeps(owner, (() => Promise.resolve({ ok: false })) as never, DEVICE, undefined, { judge: j });
  const before = snapshot(deps);
  const traceBefore = traceText();
  const id = beginTurnTrace();
  const result = await deps.safetyFirstGate!({ text, clip: new Float32Array(16000), traceId: id, evidence, directionRad: 1.5, overheard: { secondsBeforeLook: 2, ...(woke ? { woke } : {}) } });
  await settle();
  return { result, before, after: snapshot(deps), traceNew: traceText().slice(traceBefore.length) };
}

for (const woke of ["soft_word", undefined] as const) {
  describe(`${woke ?? "look wake"}: judging a clip changes nothing unless it is answered`, () => {
    test("a dropped clip", async () => {
      const r = await run(judge("no", "about"), woke);
      expect(r.result).not.toBe("allow");
      expect(r.after).toBe(r.before);
      expect(r.traceNew).not.toContain("peanuts");
    });

    test("a judge that throws", async () => {
      const r = await run((async () => { throw new Error("judge down"); }) as never, woke);
      expect(r.result).not.toBe("allow");
      expect(r.after).toBe(r.before);
    });

    test("an answer that the television check then drops", async () => {
      spies.push(spyOn(speakerNow, "metSpeakerFor").mockReturnValue({ id: "person-nadia-pu", name: "Nadia" }) as never);
      setHouseholdSettingValue(ROBOT_TV_LEARNING_KEY, true);
      spies.push(spyOn(llm, "complete").mockResolvedValue({ ok: true, value: { text: JSON.stringify({ background: true, screenWithoutPerson: true }) } } as never));
      const r = await run(judge("yes", "to"), woke, `I think Rivet might know ${TEXT}`, []);
      expect(r.result).not.toBe("allow");
      expect(r.after).toBe(r.before);
    });
  });
}

describe("an offer made for a clip lapses with nothing left behind", () => {
  test("gate level: the offer, its words and the unaccepted count are gone", async () => {
    const gate = makeAddressedGate({ deviceId: DEVICE, names: () => ["Rivet"], judge: judge("yes", "about"), offerHoldMs: 20 });
    const before = JSON.stringify({ g: gate.snapshot(), o: offerStateFor(DEVICE).snapshot(), v: heardBeforeFor(DEVICE).counts() });
    const verdict = await gate.decide({ text: "Is it going to rain tomorrow afternoon in this town?", directionRad: 1.5, voicePrint: [1, 0, 0], overheard: { secondsBeforeLook: 2, speakerKnown: false, speakerAdult: false } });
    const final = verdict?.commit ? verdict.commit() : verdict;
    expect(final?.verdict).toBe("offer");
    expect(offerStateFor(DEVICE).pending()).not.toBeNull();
    await new Promise((r) => setTimeout(r, 80));
    expect(JSON.stringify({ g: gate.snapshot(), o: offerStateFor(DEVICE).snapshot(), v: heardBeforeFor(DEVICE).counts() })).toBe(before);
  });
});
