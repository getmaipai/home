// Rule: overheard speech not addressed to the robot is dropped and nothing is stored (SOFT-WORD-01 review, 2026-12-25). A kept clip's words, memory,
// heard facts, speaker links and voice learning wait for the addressed decision; an addressed clip stores as a live line does.
import { __resetFloorsForTests } from "@/lib/robotFloor";
import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { db } from "@/db";
import { devices, people } from "@/db/schema";
import { makeDuplexDeps } from "@/lib/duplexDeps";
import * as attentive from "@/lib/attentiveListening";
import * as llm from "@/lib/llm";
import { ROBOT_TV_LEARNING_KEY } from "@/settings/robotTvDirectionKeys";
import * as heardFact from "@/lib/perception/heardFact";
import * as personMemory from "@/lib/perception/personMemory";
import * as speakerNow from "@/lib/perception/speakerNow";
import * as speakingMouth from "@/lib/perception/speakingMouth";
import { LEARN_AT_HOME_KEY } from "@/lib/perception/meetVoice";
import type { AddressedJudge } from "@/lib/robotAddressed";
import { __resetTurnTraceForTests, beginTurnTrace, timelineFile } from "@/lib/robotTurnTrace";
import { setHouseholdSettingValue, setValue } from "@/lib/settings";
import * as stack from "@/lib/stackEngine";
import { ROBOT_ADDRESSED_KEY } from "@/settings/robotAddressedKeys";
import { TURN_TRACE_KEY } from "@/settings/diagnosticKeys";
import type { PersonRow } from "@/types";

import { softWordName } from "@/lib/robotAddressed";
const DEVICE = "device-overheard-stores";
const owner = { id: "person-marlow-os", role: "owner", displayName: "Marlow" } as PersonRow;
const now = new Date().toISOString();
const person = (id: string, displayName: string, role: string) => db.insert(people).values({ id, displayName, role, avatarSeed: id, source: "test", createdAt: now, updatedAt: now, hlc: "1:0:test" } as never).onConflictDoNothing().run();
person("person-marlow-os", "Marlow", "owner");
person("person-nadia-os", "Nadia", "adult");
db.insert(devices).values({ id: DEVICE, kind: "robot", name: "Rivet", area: null, capabilities: "[]", personId: "person-marlow-os", offlineScope: "[]", watermarks: "{}", lastSeenAt: now, offlineNotifiedAt: null, createdAt: now, updatedAt: now, hlc: "1:0:test" } as never).onConflictDoNothing().run();

const LINE = "remember I am allergic to peanuts";
const spies: Array<{ mockRestore(): void; mock: { calls: unknown[][] } }> = [];
let fact: ReturnType<typeof spyOn>; let memory: ReturnType<typeof spyOn>; let voice: ReturnType<typeof spyOn>;
const judge = (could: "yes" | "no", nameUse: "to" | "about"): AddressedJudge => async () => ({ style: "conversation", could_be_for_me: could, name_use: nameUse });
const settle = () => new Promise<void>((r) => setTimeout(r, 30));

beforeEach(() => {
  __resetTurnTraceForTests();
  __resetFloorsForTests(); // an answered clip that calls the robot opens its floor; each test starts outside it
  setHouseholdSettingValue(TURN_TRACE_KEY, true);
  setHouseholdSettingValue(LEARN_AT_HOME_KEY, true);
  for (const [key, value] of [[ROBOT_ADDRESSED_KEY, true], ["robot.wake.soft_word", true], ["robot.controls", "adult"]] as const) expect(setValue(owner, `device:${DEVICE}`, key, value as never).ok).toBe(true);
  spies.push(spyOn(attentive, "overheardSilenceReason").mockReturnValue(null) as never); // not the wall clock
  spies.push(spyOn(stack, "getStackClient").mockReturnValue({ speakerEmbedding: async () => ({ data: { embedding: [1, 0, 0] } }) } as never) as never);
  spies.push(spyOn(speakerNow, "metSpeakerFor").mockReturnValue({ id: "person-nadia-os", name: "Nadia" }) as never);
  fact = spyOn(heardFact, "noteHeardFact").mockImplementation((() => undefined) as never); spies.push(fact as never);
  memory = spyOn(personMemory, "rememberForSpeaker").mockImplementation((() => undefined) as never); spies.push(memory as never);
  voice = spyOn(speakingMouth, "noteVoice").mockImplementation((() => null) as never); spies.push(voice as never);
});
afterEach(() => { spies.splice(0).forEach((s) => s.mockRestore()); setHouseholdSettingValue(TURN_TRACE_KEY, false); setHouseholdSettingValue(LEARN_AT_HOME_KEY, false); __resetTurnTraceForTests(); });

async function clip(text: string, j: AddressedJudge, woke?: "soft_word") {
  const deps = makeDuplexDeps(owner, (() => Promise.resolve({ ok: false })) as never, DEVICE, undefined, { judge: j });
  const id = beginTurnTrace();
  const result = await deps.safetyFirstGate!({ text, clip: new Float32Array(16000), traceId: id, overheard: { secondsBeforeLook: 2, ...(woke ? { woke } : {}) } });
  await settle();
  return { result, trace: existsSync(timelineFile()) ? readFileSync(timelineFile(), "utf8") : "" };
}
const nothingStored = (trace: string) => { expect(fact.mock.calls.length).toBe(0); expect(memory.mock.calls.length).toBe(0); expect(voice.mock.calls.length).toBe(0); expect(trace).not.toContain("peanuts"); expect(trace).not.toContain("Heard:"); };

describe("a kept clip stores nothing unless it was addressed to the robot", () => {
  test("a soft wake word clip that only mentions the robot: dropped, no memory, no heard fact, no voice learning, no words in the trace", async () => {
    const { result, trace } = await clip(`Rivet is so annoying, ${LINE}`, judge("no", "about"), "soft_word");
    expect(result).not.toBe("allow");
    nothingStored(trace);
  });

  // Spoken replay, 2027-01-02: "Reachy, what are we watching?" said to a sleeping robot was dropped as overheard_blocked.
  test("a clip that calls the robot by name is answered during quiet hours and while media plays; a call in progress still stops it", async () => {
    const silence = spyOn(attentive, "overheardSilenceReason"); spies.push(silence as never);
    for (const reason of ["media", "quiet_hours"] as const) {
      silence.mockReturnValue(reason);
      expect((await clip("Rivet, what are we watching", judge("yes", "to"), "soft_word")).result).toBe("allow");
      expect((await clip("what are we watching", judge("yes", "to"), "soft_word")).result).not.toBe("allow"); // no name: still silenced
      __resetFloorsForTests();
    }
    silence.mockReturnValue("in_call");
    expect((await clip("Rivet, what are we watching", judge("yes", "to"), "soft_word")).result).not.toBe("allow");
  });

  // Spoken replay, 2027-01-02: "Reachy, what are we watching?" over a television reached the hub as "Riyashi, what ..." and was dropped.
  test("a clip the robot's name detector woke for: a near hearing of the name where a call puts it is the name", async () => {
    db.update(devices).set({ name: "Reachy" }).run();
    try {
      for (const line of ["Riyashi, what are we watching", "Say Riachi what are we watching", "what are we watching, Rishi"]) {
        const { result } = await clip(line, judge("yes", "to"), "soft_word");
        expect(typeof result === "object" ? result.action : result).toBe("allow");
        expect(typeof result === "object" ? result.text : "").toContain("Reachy"); // the line goes on with the name written as the name
        __resetFloorsForTests();
      }
      const look = (await clip("Riyashi, what are we watching", judge("yes", "to"))).result; // a look wake: the detector did not hear the name
      expect(typeof look === "object" ? look.text : undefined).toBeUndefined();
    } finally { db.update(devices).set({ name: "Rivet" }).run(); }
// a look wake: the detector did not hear the name
    expect(softWordName("we saw Rivett and what a day", ["Rivet"])).toBe("we saw Rivett and what a day");
    expect(softWordName("Riyashi, what are we watching?", ["Reachy"])).toBe("Reachy, what are we watching?");
    expect(softWordName("Say Riachi what is two plus two", ["Reachy"])).toBe("Say Reachy what is two plus two"); // not where a call puts the name
  });

  test("every kept clip leaves one outcome line, with no words in it", async () => {
    const info = spyOn(console, "info").mockImplementation(() => undefined); spies.push(info as never);
    await clip(`Rivet is so annoying, ${LINE}`, judge("no", "about"), "soft_word");
    const lines = info.mock.calls.map((call) => String(call[0])).filter((line) => line.startsWith("[robot-clip]"));
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/^\[robot-clip\] result=drop reason=\S+ chars=\d+ named=(true|false) woke=soft_word$/);
    expect(lines[0]).not.toContain("peanuts");
  });

  test("a look-wake clip not meant for the robot is the same", async () => {
    const { result, trace } = await clip(`Rivet is so annoying, ${LINE}`, judge("no", "about"));
    expect(result).not.toBe("allow");
    nothingStored(trace);
  });

  test("an addressed clip still stores as a live line does", async () => {
    const { result, trace } = await clip(`Rivet, ${LINE}`, judge("yes", "to"), "soft_word");
    expect(result).toBe("allow");
    expect(trace).toContain("peanuts");
    expect(fact.mock.calls.length + memory.mock.calls.length + voice.mock.calls.length).toBeGreaterThan(0);
  });
});

describe("a kept clip's words go to no model before the verdict", () => {
  const LONG = "Rivet is so annoying, I keep telling everybody that the cat is hungry and the dog is asleep again";
  test("the television check is not run on a clip's words; a live line of the same length still is", async () => {
    setHouseholdSettingValue(ROBOT_TV_LEARNING_KEY, true);
    const assess = spyOn(llm, "complete").mockResolvedValue({ ok: false } as never);
    spies.push(assess as never);
    await clip(LONG, judge("no", "about"), "soft_word");
    await clip(LONG, judge("no", "about"));
    expect(assess.mock.calls.length).toBe(0);
    const deps = makeDuplexDeps(owner, (() => Promise.resolve({ ok: false })) as never, DEVICE, undefined, { judge: judge("no", "about") });
    await deps.safetyFirstGate!({ text: LONG, clip: new Float32Array(16000), traceId: null });
    expect(assess.mock.calls.length).toBe(1);
    setHouseholdSettingValue(ROBOT_TV_LEARNING_KEY, false);
  });

  test("an answered clip from a known adult still gets the television check on its words, after the verdict", async () => {
    setHouseholdSettingValue(ROBOT_TV_LEARNING_KEY, true);
    const saying = (background: boolean) => spyOn(llm, "complete").mockResolvedValue({ ok: true, value: { text: JSON.stringify({ background, screenWithoutPerson: background }) } } as never);
    const TV = "I think Rivet might know, and that is why the committee decided that the harvest festival would move to the first weekend of the month";
    let assess = saying(true); spies.push(assess as never);
    expect((await clip(TV, judge("yes", "to"), "soft_word")).result).toBe("drop");
    expect(assess.mock.calls.length).toBe(1);
    assess.mockRestore();
    assess = saying(false); spies.push(assess as never);
    expect((await clip(TV, judge("yes", "to"), "soft_word")).result).toBe("allow");
    setHouseholdSettingValue(ROBOT_TV_LEARNING_KEY, false);
  });
});
