// SOFT-WORD-01 review round 5: through the real session, a kept clip changes nothing unless its FINAL outcome is an answer, and never touches a live
// line that is in progress: not its trace, not its words, not its label. Also the television learner, the offer counters and the commit's once-guard.
import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { count, eq } from "drizzle-orm";
import { db } from "@/db";
import { devices, memoryRecords, people, robotAddressedDecisions } from "@/db/schema";
import * as attentive from "@/lib/attentiveListening";
import { makeDuplexDeps } from "@/lib/duplexDeps";
import { createDuplexSession, type TranscriptEvent } from "@/lib/duplexSession";
import * as llm from "@/lib/llm";
import { LEARN_AT_HOME_KEY } from "@/lib/perception/meetVoice";
import * as speakerNow from "@/lib/perception/speakerNow";
import type { AddressedJudge } from "@/lib/robotAddressed";
import { makeAddressedGate } from "@/lib/robotAddressedGate";
import { offerStateFor, resetOfferStates } from "@/lib/robotAddressedOffer";
import { learnedTvSnapshot } from "@/lib/robotTvLearning";
import { __resetTurnTraceForTests, beginTurnTrace, noteTurnStage, timelineFile } from "@/lib/robotTurnTrace";
import { setHouseholdSettingValue, setValue } from "@/lib/settings";
import * as stack from "@/lib/stackEngine";
import { heardBeforeFor, resetHeardBefore } from "@/lib/voiceHeardBefore";
import { ROBOT_ADDRESSED_KEY } from "@/settings/robotAddressedKeys";
import { TURN_TRACE_KEY } from "@/settings/diagnosticKeys";
import { ROBOT_TV_LEARNING_KEY } from "@/settings/robotTvDirectionKeys";
import type { PersonRow } from "@/types";

const DEVICE = "device-overheard-pure5";
const owner = { id: "person-marlow-p5", role: "owner", displayName: "Marlow" } as PersonRow;
const now = new Date().toISOString();
const person = (id: string, displayName: string, role: string) => db.insert(people).values({ id, displayName, role, avatarSeed: id, source: "test", createdAt: now, updatedAt: now, hlc: "1:0:test" } as never).onConflictDoNothing().run();
person(owner.id, "Marlow", "owner");
person("person-nadia-p5", "Nadia", "adult");
db.insert(devices).values({ id: DEVICE, kind: "robot", name: "Rivet", area: null, capabilities: "[]", personId: owner.id, offlineScope: "[]", watermarks: "{}", lastSeenAt: now, offlineNotifiedAt: null, createdAt: now, updatedAt: now, hlc: "1:0:test" } as never).onConflictDoNothing().run();

const spies: Array<{ mockRestore(): void }> = [];
const logged: string[] = [];
const judge = (could: "yes" | "no", nameUse: "to" | "about"): AddressedJudge => async () => ({ style: "conversation", could_be_for_me: could, name_use: nameUse });
const settle = async () => { for (let i = 0; i < 8; i += 1) await new Promise<void>((r) => setTimeout(r, 0)); };
const LONG = "my name is Zed and remember I am allergic to peanuts, and the weather is quite lovely today in the town";
const empty = { v: 1, t_ns: 1, speech: true, voice_bearing_deg: 90, align_ms: 0, faces: [], looked: true };

beforeEach(() => {
  __resetTurnTraceForTests(); resetHeardBefore(); resetOfferStates(); logged.length = 0;
  setHouseholdSettingValue(TURN_TRACE_KEY, true);
  setHouseholdSettingValue(LEARN_AT_HOME_KEY, true);
  for (const [key, value] of [[ROBOT_ADDRESSED_KEY, true], ["robot.wake.soft_word", true], ["robot.controls", "adult"]] as const) expect(setValue(owner, `device:${DEVICE}`, key, value as never).ok).toBe(true);
  spies.push(spyOn(attentive, "overheardSilenceReason").mockReturnValue(null));
  spies.push(spyOn(stack, "getStackClient").mockReturnValue({ speakerEmbedding: async () => ({ data: { embedding: [1, 0, 0] } }) } as never));
  for (const level of ["info", "log", "warn", "error"] as const) spies.push(spyOn(console, level).mockImplementation(((...args: unknown[]) => { logged.push(args.map(String).join(" ")); }) as never));
});
afterEach(() => { spies.splice(0).forEach((s) => s.mockRestore()); setHouseholdSettingValue(TURN_TRACE_KEY, false); setHouseholdSettingValue(LEARN_AT_HOME_KEY, false); setHouseholdSettingValue(ROBOT_TV_LEARNING_KEY, false); __resetTurnTraceForTests(); });

type Deps = ReturnType<typeof makeDuplexDeps>;
function stores(deps: Deps) {
  return JSON.stringify({
    deps: deps.snapshot?.(), voices: heardBeforeFor(DEVICE).counts(), offers: offerStateFor(DEVICE).snapshot(), tv: learnedTvSnapshot(),
    decisions: db.select().from(robotAddressedDecisions).where(eq(robotAddressedDecisions.deviceId, DEVICE)).all().map((r) => [r.id, r.label]),
    people: db.select({ n: count() }).from(people).get()!.n, memories: db.select({ n: count() }).from(memoryRecords).get()!.n,
  });
}

/** The real session on real deps. `script` maps a frame number (clip frames first) to transcriber events; the clip is 100 frames, live speech follows. */
async function drive(opts: { script: Record<number, TranscriptEvent[]>; j: AddressedJudge; woke: "soft_word" | undefined; frames: number; evidence?: unknown[]; direction?: number; clipDirection?: boolean }) {
  const deps = makeDuplexDeps(owner, (() => Promise.resolve({ ok: false })) as never, DEVICE, undefined, { judge: opts.j });
  const stages: Array<[string, string]> = [];
  deps.trace = { ...deps.trace!, begin: beginTurnTrace, note: (id: string | null, stage: string, detail?: unknown) => { if (id) stages.push([id, stage]); (noteTurnStage as (...a: unknown[]) => void)(id, stage, detail); } } as never;
  let frame = 0;
  deps.transcribe = { push: () => opts.script[++frame] ?? [] };
  deps.synthesize = () => new Int16Array(9600);
  let clock = 0;
  deps.now = () => clock;
  const s = createDuplexSession(deps, () => undefined);
  const before = stores(deps);
  for (const sample of opts.evidence ?? []) s.evidence(sample);
  if (opts.direction !== undefined) s.direction(opts.direction);
  s.overheard({ startedMsAgo: 3000, endedMsAgo: 1000 }, opts.woke);
  const liveTrace = { id: null as string | null };
  for (let i = 0; i < opts.frames; i += 1) { clock += 0.02; s.audio(new Int16Array(320).fill(4000)); s.tick(); await settle(); if (liveTrace.id === null) liveTrace.id = s.snapshot().hearTrace; }
  const session = s.snapshot();
  s.close();
  return { before, after: stores(deps), session, stages, liveTrace: liveTrace.id };
}

// The clip (100 frames plus 40 of padding, fed on the first call) speaks at frames 2..10; its slow final lands at frame 190 while a live line began at frame 150.
const LATE: Record<number, TranscriptEvent[]> = {
  2: [{ type: "speechStart" }], 5: [{ type: "partial", text: "clip words only" }],
  10: [{ type: "speechEnd" }],
  150: [{ type: "speechStart" }], 155: [{ type: "partial", text: "live words here" }],
  190: [{ type: "final", text: LONG }],
};

for (const woke of ["soft_word", undefined] as const) {
  describe(`${woke ?? "look wake"}: a late clip through the real session`, () => {
    test("a dropped clip leaves the stores and the live line alone", async () => {
      const r = await drive({ script: LATE, j: judge("no", "about"), woke, frames: 230 });
      expect(r.after).toBe(r.before);
      expect(r.session.lastWords).toEqual(["live", "words", "here"]); // the clip's partial never replaced them
      const onLive = r.stages.filter(([id]) => id === r.liveTrace).map(([, stage]) => stage);
      expect(onLive).not.toContain("dropped");
      expect(onLive).not.toContain("not_addressed");
      expect(logged.join("\n")).not.toContain("Nadia"); // no name and no embedding reaches a log
      expect(logged.join("\n")).not.toMatch(/embedding|\[1,\s*0,\s*0\]/i);
    });

    test("an answer that the television check drops teaches the learner nothing", async () => {
      spies.push(spyOn(speakerNow, "metSpeakerFor").mockReturnValue({ id: "person-nadia-p5", name: "Nadia" }) as never);
      setHouseholdSettingValue(ROBOT_TV_LEARNING_KEY, true);
      spies.push(spyOn(llm, "complete").mockResolvedValue({ ok: true, value: { text: JSON.stringify({ background: true, screenWithoutPerson: true }) } } as never));
      const r = await drive({ script: { ...LATE, 190: [{ type: "final", text: `I think Rivet might know ${LONG}` }] }, j: judge("yes", "to"), woke, frames: 230, evidence: [empty, empty, empty, empty], direction: 1.5 });
      expect(r.after).toBe(r.before);
    });

    test("control: an answered clip does teach the learner (so the test above means something)", async () => {
      spies.push(spyOn(speakerNow, "metSpeakerFor").mockReturnValue({ id: "person-nadia-p5", name: "Nadia" }) as never);
      setHouseholdSettingValue(ROBOT_TV_LEARNING_KEY, true);
      const r = await drive({ script: { ...LATE, 190: [{ type: "final", text: "Rivet please turn on the kitchen light" }] }, j: judge("yes", "to"), woke, frames: 230, evidence: [empty, empty, empty, empty], direction: 1.5 });
      expect(JSON.parse(r.after).tv).not.toEqual(JSON.parse(r.before).tv);
    });
  });
}

describe("a clip is committed once, and labels only its own decision", () => {
  test("a live line decided while the clip waits keeps its own label and pending decision", async () => {
    const gate = makeAddressedGate({ deviceId: DEVICE, names: () => ["Rivet"], judge: judge("yes", "to") });
    const adult = { secondsBeforeLook: 2, speakerKnown: true, speakerAdult: true };
    await gate.decide({ text: "Rivet what time is it", directionRad: 1 }); // L0, the decision a following line labels
    const clipVerdict = await gate.decide({ text: "Rivet please turn on the kitchen light", overheard: adult });
    expect(clipVerdict?.verdict).toBe("answer");
    await gate.decide({ text: "Rivet and the weather today", directionRad: 1 }); // L1, a live line decided during the clip's wait
    const liveRows = () => db.select().from(robotAddressedDecisions).where(eq(robotAddressedDecisions.deviceId, DEVICE)).all();
    const rowsBefore = liveRows().length;
    const livePending = JSON.stringify(gate.snapshot().pending);
    const first = clipVerdict!.commit!();
    const second = clipVerdict!.commit!();
    expect(second).toBe(first); // once
    expect(liveRows().length).toBe(rowsBefore + 1); // one decision recorded for the clip, not two
    expect(JSON.stringify(gate.snapshot().pending)).toBe(livePending); // the live line stays the pending one
    const liveRow = liveRows().find((r) => JSON.stringify(gate.snapshot().pending).includes(r.id));
    expect(liveRow?.label ?? null).toBeNull(); // and the clip's words labelled nothing of it
  });
});

describe("an offer made for a clip (round 6)", () => {
  test("it sends no words to the television model and teaches the learner nothing before anyone accepts", async () => {
    setHouseholdSettingValue(ROBOT_TV_LEARNING_KEY, true);
    const model = spyOn(llm, "complete").mockResolvedValue({ ok: true, value: { text: JSON.stringify({ background: false, screenWithoutPerson: false }) } } as never);
    spies.push(model as never);
    const r = await drive({ script: { ...LATE, 190: [{ type: "final", text: `Is it going to rain tomorrow afternoon, ${LONG}` }] }, j: judge("yes", "about"), woke: undefined, frames: 230, evidence: [empty, empty, empty, empty], direction: 1.5 });
    expect(model.mock.calls.length).toBe(0);
    expect(JSON.parse(r.after).tv).toEqual(JSON.parse(r.before).tv);
    expect(JSON.parse(r.after).offers.pending).not.toBeNull(); // the offer itself was made
  });

  test("an accepted offer's joined words need the accepting voice to be a confirmed one", async () => {
    const deps = makeDuplexDeps(owner, (() => Promise.resolve({ ok: false })) as never, DEVICE, undefined, { judge: judge("yes", "about") });
    const clipAt = { secondsBeforeLook: 2 };
    const offered = await deps.safetyFirstGate!({ text: `Is it going to rain tomorrow afternoon, ${LONG}`, clip: new Float32Array(16000), traceId: null, overheard: clipAt });
    expect(offered).not.toBe("allow");
    expect(offerStateFor(DEVICE).pending()).not.toBeNull();
    // The person says "yes" in a voice that is not confirmed: the joined words, which the person never said, are not answered.
    const answer = await deps.safetyFirstGate!({ text: "yes please", clip: new Float32Array(16000), traceId: null, directionRad: undefined });
    expect(answer === "allow" || (typeof answer === "object" && answer.action === "allow" && (answer.text ?? "").includes("rain"))).toBe(false);
  });
});
