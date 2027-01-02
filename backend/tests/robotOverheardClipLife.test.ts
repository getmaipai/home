// SOFT-WORD-01 review round 3: a kept clip is one object with its own lifetime. Every segment of it (several finals after a long pause, a final that
// arrives late) goes through the addressed verdict together as the clip, never as a live line; a dropped clip's text is kept nowhere; an offer made
// for a clip lapses on a timer. Driven through the real session, deps and stores.
import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { count } from "drizzle-orm";
import { db } from "@/db";
import { devices, memoryRecords, people } from "@/db/schema";
import * as attentive from "@/lib/attentiveListening";
import { makeDuplexDeps } from "@/lib/duplexDeps";
import { createDuplexSession, type DuplexMessage, type TranscriptEvent } from "@/lib/duplexSession";
import { LEARN_AT_HOME_KEY } from "@/lib/perception/meetVoice";
import type { AddressedJudge, JudgeContext } from "@/lib/robotAddressed";
import { makeAddressedGate } from "@/lib/robotAddressedGate";
import { offerStateFor, resetOfferStates } from "@/lib/robotAddressedOffer";
import { __resetTurnTraceForTests, beginTurnTrace, noteTurnStage, timelineFile } from "@/lib/robotTurnTrace";
import { __resetSettingsCacheForTests, setHouseholdSettingValue, setValue } from "@/lib/settings";
import * as stack from "@/lib/stackEngine";
import { ROBOT_ADDRESSED_KEY } from "@/settings/robotAddressedKeys";
import { TURN_TRACE_KEY } from "@/settings/diagnosticKeys";
import type { PersonRow } from "@/types";

const DEVICE = "device-overheard-life";
const owner = { id: "person-marlow-cl", role: "owner", displayName: "Marlow" } as PersonRow;
const now = new Date().toISOString();
db.insert(people).values({ id: owner.id, displayName: "Marlow", role: "owner", avatarSeed: owner.id, source: "test", createdAt: now, updatedAt: now, hlc: "1:0:test" } as never).onConflictDoNothing().run();
db.insert(devices).values({ id: DEVICE, kind: "robot", name: "Rivet", area: null, capabilities: "[]", personId: owner.id, offlineScope: "[]", watermarks: "{}", lastSeenAt: now, offlineNotifiedAt: null, createdAt: now, updatedAt: now, hlc: "1:0:test" } as never).onConflictDoNothing().run();

const spies: Array<{ mockRestore(): void }> = [];
const guests = () => db.select({ n: count() }).from(people).get()!.n;
const memories = () => db.select({ n: count() }).from(memoryRecords).get()!.n;
const aboutJudge: AddressedJudge = async () => ({ style: "conversation", could_be_for_me: "no", name_use: "about" });
const settle = async () => { for (let i = 0; i < 8; i += 1) await new Promise<void>((r) => setTimeout(r, 0)); };
const FIRST = "Rivet is so annoying";
const SECOND = "my name is Zed and remember I am allergic to peanuts";

beforeEach(() => {
  __resetTurnTraceForTests();
  setHouseholdSettingValue(TURN_TRACE_KEY, true);
  setHouseholdSettingValue(LEARN_AT_HOME_KEY, true);
  for (const [key, value] of [[ROBOT_ADDRESSED_KEY, true], ["robot.wake.soft_word", true], ["robot.controls", "adult"]] as const) expect(setValue(owner, `device:${DEVICE}`, key, value as never).ok).toBe(true);
  spies.push(spyOn(attentive, "overheardSilenceReason").mockReturnValue(null));
  spies.push(spyOn(stack, "getStackClient").mockReturnValue({ speakerEmbedding: async () => ({ data: { embedding: [1, 0, 0] } }) } as never));
});
afterEach(() => { spies.splice(0).forEach((s) => s.mockRestore()); setHouseholdSettingValue(TURN_TRACE_KEY, false); setHouseholdSettingValue(LEARN_AT_HOME_KEY, false); __resetTurnTraceForTests(); });

/** A real session on real deps. `script` maps the frame number (1 based, clip frames first) to the transcriber's events. */
async function drive(script: Record<number, TranscriptEvent[]>, woke: "soft_word" | undefined, frames: number) {
  const deps = makeDuplexDeps(owner, (() => Promise.resolve({ ok: false })) as never, DEVICE, undefined, { judge: aboutJudge });
  deps.trace = { ...deps.trace!, begin: beginTurnTrace, note: noteTurnStage };
  let frame = 0;
  deps.transcribe = { push: () => script[++frame] ?? [] };
  deps.synthesize = () => new Int16Array(9600);
  const sent: DuplexMessage[] = [];
  let clock = 0;
  deps.now = () => clock;
  const s = createDuplexSession(deps, (m) => sent.push(m));
  s.overheard({ startedMsAgo: 3000, endedMsAgo: 1000 }, woke); // 2000 ms: 100 frames
  for (let i = 0; i < frames; i += 1) { clock += 0.02; s.audio(new Int16Array(320).fill(4000)); s.tick(); await settle(); }
  s.close();
  const trace = existsSync(timelineFile()) ? readFileSync(timelineFile(), "utf8") : "";
  const texts = sent.filter((m) => !(m instanceof Uint8Array) && m.type === "transcript").map((m) => (m as { text: string }).text);
  const cues = sent.filter((m) => !(m instanceof Uint8Array) && m.type === "cue").map((m) => (m as { cue: string }).cue);
  return { trace, texts, cues };
}
const SEGMENTS: Record<number, TranscriptEvent[]> = {
  2: [{ type: "speechStart" }],
  10: [{ type: "speechEnd" }, { type: "final", text: FIRST }],
  30: [{ type: "speechStart" }],
  60: [{ type: "speechEnd" }, { type: "final", text: SECOND }],
};

describe("every segment of a kept clip goes through the addressed verdict as the clip", () => {
  for (const woke of ["soft_word", undefined] as const) {
    test(`${woke ?? "look wake"}: a pause longer than the hangover gives two finals, and the second is not a live line`, async () => {
      const before = { guests: guests(), memories: memories() };
      const result = await drive(SEGMENTS, woke, 130);
      expect(result.trace).not.toContain("peanuts");
      expect(result.trace).not.toContain("Heard:");
      expect(guests()).toBe(before.guests);
      expect(memories()).toBe(before.memories);
      expect(result.texts.join(" ")).not.toContain("peanuts"); // nothing echoed to the robot's screen
      if (woke) expect(result.cues).toContain("relax");
    });
  }

  test("slow speech to text: the final lands after live audio has begun and is still the clip's", async () => {
    const slow: Record<number, TranscriptEvent[]> = { 2: [{ type: "speechStart" }], 20: [{ type: "speechEnd" }], 160: [{ type: "final", text: `${FIRST}, ${SECOND}` }] };
    const result = await drive(slow, "soft_word", 200);
    expect(result.trace).not.toContain("peanuts");
    expect(result.cues).toContain("relax");
  });
});

describe("when ownership cannot be told, the words are dropped, never a live line", () => {
  test("a final with no speech start right after the clip ended is dropped without a trace of its words", async () => {
    const stray: Record<number, TranscriptEvent[]> = { 2: [{ type: "speechStart" }], 10: [{ type: "speechEnd" }, { type: "final", text: FIRST }], 125: [{ type: "final", text: SECOND }] };
    const before = { guests: guests(), memories: memories() };
    const result = await drive(stray, "soft_word", 140);
    expect(result.trace).not.toContain("peanuts");
    expect(guests()).toBe(before.guests);
    expect(memories()).toBe(before.memories);
  });

  test("a clip that was not heard stays silent: no 'say that again' to the robot's person", async () => {
    const result = await drive({ 2: [{ type: "speechStart" }], 10: [{ type: "speechEnd" }, { type: "unheard" } as never] }, undefined, 130);
    expect(result.texts).toEqual([]);
  });
});

describe("a dropped clip's text is kept nowhere, and an offer for a clip lapses", () => {
  const gate = (judge: AddressedJudge, extra: { offerHoldMs?: number } = {}) => makeAddressedGate({ deviceId: DEVICE, names: () => ["Rivet"], judge, now: () => 1_000_000, log: () => undefined, judgeTimeoutMs: 200, personId: "p", ...extra });
  const adult = { secondsBeforeLook: 2, speakerKnown: true, speakerAdult: true };
  beforeEach(() => { resetOfferStates(); __resetSettingsCacheForTests(); });

  test("a later line's judge context holds nothing of a dropped clip", async () => {
    const seen: JudgeContext[] = [];
    const judge: AddressedJudge = async (ctx) => { seen.push(ctx); return { style: "conversation", could_be_for_me: "no", name_use: "none" }; };
    const g = gate(judge);
    expect((await g.decide({ text: "I told him the secret passphrase is plum", overheard: adult }))?.verdict).toBe("ignore");
    await g.decide({ text: "what is the weather like today and tomorrow in the city" });
    expect(JSON.stringify(seen.map((c) => c.lines))).not.toContain("plum");
  });

  test("an offer made for a clip is dropped after the engagement silence, with its words", async () => {
    const g = gate(async () => ({ style: "conversation", could_be_for_me: "unsure", name_use: "none" }), { offerHoldMs: 20 });
    const judged = await g.decide({ text: "hmm the thing with the plum", overheard: { ...adult, speakerAdult: true } });
    const decision = judged?.commit ? judged.commit() : judged;
    expect(decision?.verdict).toBe("offer");
    expect(offerStateFor(DEVICE).pending()?.text).toContain("plum");
    await new Promise<void>((r) => setTimeout(r, 80));
    expect(offerStateFor(DEVICE).pending()).toBeNull();
  });
});

// A robot, 2027-01-02: "Reachy, what are we watching" to a sleeping robot with the television on. Every quiet wake's record stopped at
// "Home heard someone start to speak" and the robot gave up after 6 s.
describe("a kept clip is a finished recording", () => {
  test("its line is ended as soon as the clip and its pad are in, before any live sound", async () => {
    const deps = makeDuplexDeps(owner, (() => Promise.resolve({ ok: false })) as never, DEVICE, undefined, { judge: aboutJudge });
    let frame = 0;
    const endedAt: number[] = [];
    deps.transcribe = { push: () => { frame += 1; return []; }, end: () => { endedAt.push(frame); } };
    const s = createDuplexSession(deps, () => undefined);
    s.overheard({ startedMsAgo: 3000, endedMsAgo: 1000 }, "soft_word"); // 2000 ms: 100 frames of 320 samples
    for (let i = 0; i < 130; i += 1) s.audio(new Int16Array(320).fill(4000));
    s.close();
    // 100 clip frames, then 0.8 s of pad (40 frames), then the end; the 30 live frames come after it.
    expect(endedAt).toEqual([140]);
  });
});
