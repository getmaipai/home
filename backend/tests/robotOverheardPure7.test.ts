// SOFT-WORD-01 review round 6, follow-ups 3 and 4: a clip's judge reading never lands in a live line's record, and a clip's speech end is not someone speaking now.
import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import * as attentive from "@/lib/attentiveListening";
import { setHouseholdSettingValue, setValue } from "@/lib/settings";
import { TURN_TRACE_KEY } from "@/settings/diagnosticKeys";
import { __resetTurnTraceForTests, beginTurnTrace, noteTurnStage, timelineFile } from "@/lib/robotTurnTrace";
import { existsSync, readFileSync } from "node:fs";
import { ROBOT_ADDRESSED_KEY } from "@/settings/robotAddressedKeys";
import { createDuplexSession, type TranscriptEvent } from "@/lib/duplexSession";
import { makeDuplexDeps } from "@/lib/duplexDeps";
import type { AddressedJudge } from "@/lib/robotAddressed";
import { makeAddressedGate } from "@/lib/robotAddressedGate";
import { resetHeardBefore } from "@/lib/voiceHeardBefore";
import { resetOfferStates } from "@/lib/robotAddressedOffer";
import { db } from "@/db";
import { devices, people } from "@/db/schema";
import type { PersonRow } from "@/types";

const DEVICE = "device-overheard-pure7";
const owner = { id: "person-marlow-p7", role: "owner", displayName: "Marlow" } as PersonRow;
const now = new Date().toISOString();
db.insert(people).values({ id: owner.id, displayName: "Marlow", role: "owner", avatarSeed: owner.id, source: "test", createdAt: now, updatedAt: now, hlc: "1:0:test" } as never).run();
db.insert(devices).values({ id: DEVICE, kind: "robot", name: "Rivet", area: null, capabilities: "[]", personId: owner.id, offlineScope: "[]", watermarks: "{}", lastSeenAt: now, offlineNotifiedAt: null, createdAt: now, updatedAt: now, hlc: "1:0:test" } as never).onConflictDoNothing().run();
const spies: Array<{ mockRestore(): void }> = [];
beforeEach(() => {
  resetHeardBefore(); resetOfferStates();
  for (const [key, value] of [[ROBOT_ADDRESSED_KEY, true], ["robot.wake.soft_word", true], ["robot.controls", "adult"]] as const) expect(setValue(owner, `device:${DEVICE}`, key, value as never).ok).toBe(true);
  spies.push(spyOn(attentive, "overheardSilenceReason").mockReturnValue(null));
  __resetTurnTraceForTests(); setHouseholdSettingValue(TURN_TRACE_KEY, true);
});
afterEach(() => { spies.splice(0).forEach((x) => x.mockRestore()); setHouseholdSettingValue(TURN_TRACE_KEY, false); });

describe("follow-up 3: the clip's judge reading stays out of the live line's record", () => {
  test("a live line judged while a clip's judge is still waiting keeps its own reading after the clip ends", async () => {
    let release!: () => void;
    const slow = new Promise<void>((resolve) => { release = resolve; });
    let calls = 0;
    const judge: AddressedJudge = async () => {
      calls += 1;
      if (calls === 1) { await slow; return { style: "conversation", could_be_for_me: "no", name_use: "about" }; } // the clip's
      return { style: "conversation", could_be_for_me: "yes", name_use: "to" }; // the live line's
    };
    const gate = makeAddressedGate({ deviceId: DEVICE, names: () => ["Rivet"], judge });
    const clipP = gate.decide({ text: "we should get the kitchen light fixed soon honestly", overheard: { secondsBeforeLook: 2, speakerKnown: true, speakerAdult: true } });
    await new Promise((resolve) => setTimeout(resolve, 5));
    await gate.decide({ text: "so what do you think about all of that then", directionRad: 1 });
    const live = JSON.stringify(gate.snapshot().lastReading);
    expect(live).toContain("\"to\"");
    release();
    await clipP;
    expect(JSON.stringify(gate.snapshot().lastReading)).toBe(live); // neither wiped nor replaced by the clip's
  });
});

describe("follow-up 4: a clip's speech end", () => {
  test("asks for no picture and sends no look; live speech still does", async () => {
    const deps = makeDuplexDeps(owner, (() => Promise.resolve({ ok: false })) as never, DEVICE);
    let asked = 0;
    deps.askForPicture = () => { asked += 1; return true; };
    const script: Record<number, TranscriptEvent[]> = { 2: [{ type: "speechStart" }], 10: [{ type: "speechEnd" }], 150: [{ type: "speechStart" }], 160: [{ type: "speechEnd" }] };
    let frame = 0;
    deps.transcribe = { push: () => script[++frame] ?? [] };
    deps.synthesize = () => new Int16Array(9600);
    const sent: unknown[] = [];
    const s = createDuplexSession(deps, (event) => { sent.push(event); });
    s.overheard({ startedMsAgo: 3000, endedMsAgo: 1000 }, "soft_word");
    const run = async (n: number) => { for (let i = 0; i < n; i += 1) { s.audio(new Int16Array(320).fill(4000)); s.tick(); await new Promise<void>((r) => setTimeout(r, 0)); } };
    await run(100); // the clip is the first 100 frames: its speech started and ended inside it
    expect(asked).toBe(0);
    expect(sent.some((e) => (e as { type?: string }).type === "look")).toBe(false);
    await run(40); // live speech ends at transcriber frame 160
    expect(asked).toBe(1);
    s.close();
  });
});

describe("follow-up 5: what a dropped clip tells the robot about its trace", () => {
  test("the trace id goes out, but a dropped clip never asks the robot to keep words, even when the owner turned word keeping on", async () => {
    const deps = makeDuplexDeps(owner, (() => Promise.resolve({ ok: false })) as never, DEVICE, undefined, { judge: async () => ({ style: "conversation", could_be_for_me: "no", name_use: "about" }) });
    deps.trace = { ...deps.trace!, begin: beginTurnTrace, note: noteTurnStage as never, keepWords: () => true };
    const script: Record<number, TranscriptEvent[]> = { 2: [{ type: "speechStart" }], 10: [{ type: "speechEnd" }], 20: [{ type: "final", text: "we should get the kitchen light fixed soon honestly" }] };
    let frame = 0;
    deps.transcribe = { push: () => script[++frame] ?? [] };
    deps.synthesize = () => new Int16Array(9600);
    const sent: Array<{ type?: string; words?: boolean }> = [];
    const s = createDuplexSession(deps, (event) => { sent.push(event as never); });
    s.overheard({ startedMsAgo: 3000, endedMsAgo: 1000 }, "soft_word");
    for (let i = 0; i < 130; i += 1) { s.audio(new Int16Array(320).fill(4000)); s.tick(); await new Promise<void>((r) => setTimeout(r, 0)); }
    s.close();
    const traces = sent.filter((e) => e.type === "trace");
    expect(traces.length).toBeGreaterThan(0);
    // The persisted timeline for the dropped clip holds stages and a count, never its words.
    const file = existsSync(timelineFile()) ? readFileSync(timelineFile(), "utf8") : "";
    expect(file).not.toContain("kitchen light");
    expect(file).toContain("(51 characters)");
    expect(traces.at(-1)!.words).toBe(false); // the clip's own trace; an earlier one is the live line's, which follows the live rule
  });
});
