import { describe, expect, test } from "bun:test";
import { classifyCharacter, speechCueFor, stageChips, type ChipSource } from "./packStages";

describe("COMP-23 classifyCharacter: photo human or stylised from the face check", () => {
  test("landmarks mean a photo human, no face means stylised, and each call records its reason", () => {
    const human = classifyCharacter({ asked: "photo", gate: { kind: "ok", landmarks: { leftEye: [[1, 2]] } } });
    expect(human).toMatchObject({ treatment: "photo_human", source: "landmarks" }); expect(human.reason.length).toBeGreaterThan(20);
    const frog = classifyCharacter({ asked: "photo", gate: { kind: "ok", landmarks: null } });
    expect(frog).toMatchObject({ treatment: "stylised", source: "no_face" }); expect(frog.reason).toMatch(/no face/);
  });
  test("a picture chosen as a drawing is stylised without the check; a check that could not run keeps what the person chose and says so", () => {
    expect(classifyCharacter({ asked: "stylised", gate: null })).toMatchObject({ treatment: "stylised", source: "asked" });
    expect(classifyCharacter({ asked: "photo", gate: { kind: "down" } })).toMatchObject({ treatment: "photo_human", source: "check_unavailable" });
    expect(classifyCharacter({ asked: "photo", gate: null })).toMatchObject({ treatment: "photo_human", source: "asked" });
  });
  test("treat as overrides a wrong call either way, whatever the check said", () => {
    expect(classifyCharacter({ asked: "photo", gate: { kind: "ok", landmarks: {} }, treatAs: "stylised" })).toMatchObject({ treatment: "stylised", source: "override" });
    expect(classifyCharacter({ asked: "photo", gate: { kind: "ok", landmarks: null }, treatAs: "photo_human" })).toMatchObject({ treatment: "photo_human", source: "override" });
    expect(classifyCharacter({ asked: "stylised", gate: null, treatAs: "photo_human" })).toMatchObject({ treatment: "photo_human", source: "override" });
  });
  test("speech cue: a photo human nods, a stylised character with a mouth gets mouths, without one it pulses", () => {
    expect(speechCueFor("photo_human", true)).toBe("nod"); expect(speechCueFor("photo_human", false)).toBe("nod");
    expect(speechCueFor("stylised", true)).toBe("mouth"); expect(speechCueFor("stylised", false)).toBe("pulse");
  });
});

const stage = (status: string, extra: Record<string, unknown> = {}) => ({ status, reasons: [] as string[], report: null, ...extra }) as ChipSource["stages"][string];
const base = (over: Partial<ChipSource> = {}): ChipSource => ({
  mode: "preview", status: "running", stage: "instant", waiting_for: null, instantInstalled: false, installDone: false, percent: 0, cue: null,
  stages: { instant: stage("running"), talking: stage("pending"), source: stage("pending"), clips: stage("pending"), track: stage("pending"), shapes: stage("pending"), emotion: stage("pending"), assemble: stage("pending"), validate: stage("pending"), install: stage("pending") },
  ...over,
});
const states = (src: ChipSource) => stageChips(src).map((c) => `${c.id}:${c.state}`);

describe("COMP-23 stageChips: three chips in order, each with its state", () => {
  test("while the idle loop is made, only it works and nothing can be viewed yet", () => {
    expect(states(base())).toEqual(["idle:working", "talking:pending", "improving:pending"]);
    expect(stageChips(base()).every((c) => !c.viewable)).toBe(true);
  });
  test("idle is ready and viewable the moment it is installed, while talking still works", () => {
    const src = base({ instantInstalled: true, stage: "talking", stages: { ...base().stages, instant: stage("done"), talking: stage("running", { report: { cue: "mouth", progress: 40 } }) } });
    const chips = stageChips(src);
    expect(chips.map((c) => `${c.id}:${c.state}:${c.viewable}`)).toEqual(["idle:ready:true", "talking:working:true", "improving:pending:false"]);
    expect(chips[1]!.progress).toBe(40);
  });
  test("a stylised character with a mouth ends with idle and talking ready", () => {
    const src = base({ status: "done", stage: null, instantInstalled: true, stages: { ...base().stages, instant: stage("done"), talking: stage("done", { report: { cue: "mouth" } }) } });
    expect(states(src)).toEqual(["idle:ready", "talking:ready", "improving:pending"]);
  });
  test("a photo human without a lip-sync provider says talking is not available yet and keeps the nod", () => {
    const src = base({ status: "done", stage: null, instantInstalled: true, stages: { ...base().stages, instant: stage("done"), talking: stage("done", { report: { cue: "nod", unavailable: true } }) } });
    const chips = stageChips(src); expect(chips[1]).toMatchObject({ state: "unavailable", why: "no_lip_sync", cue: "nod", viewable: true });
  });
  test("no mouth found: talking is ready with the pulse reason", () => {
    const src = base({ status: "done", stage: null, instantInstalled: true, stages: { ...base().stages, instant: stage("done"), talking: stage("done", { report: { cue: "pulse" } }) } });
    expect(stageChips(src)[1]).toMatchObject({ state: "ready", why: "no_mouth_pulse", cue: "pulse" });
  });
  test("a failed talking stage leaves idle ready and viewable and names what to do", () => {
    const src = base({ status: "failed", instantInstalled: true, stages: { ...base().stages, instant: stage("done"), talking: stage("failed", { reasons: ["The mouth shapes did not come out. Try again."] }) } });
    const chips = stageChips(src); expect(chips[0]).toMatchObject({ state: "ready", viewable: true }); expect(chips[1]).toMatchObject({ state: "failed", detail: "The mouth shapes did not come out. Try again.", viewable: true });
  });
  test("improving: working with progress, waiting for the person, failed but earlier stages kept, then ready and replacing both", () => {
    const done = { instant: stage("done"), talking: stage("done", { report: { cue: "mouth" } }) };
    const full = (over: Partial<ChipSource>, qs: Record<string, ReturnType<typeof stage>> = {}) => base({ mode: "full", instantInstalled: true, stages: { ...base().stages, ...done, ...qs }, ...over });
    expect(stageChips(full({ percent: 30 }, { source: stage("done"), clips: stage("running") }))[2]).toMatchObject({ state: "working", progress: 30 });
    expect(stageChips(full({ status: "waiting_approval", waiting_for: "B" }))[2]).toMatchObject({ state: "working", why: "waiting_for_you" });
    const failed = stageChips(full({ status: "failed" }, { emotion: stage("failed", { reasons: ["Could not check a picture."] }) }));
    expect(failed.map((c) => `${c.id}:${c.state}`)).toEqual(["idle:ready", "talking:ready", "improving:failed"]); expect(failed[2]!.detail).toBe("Could not check a picture.");
    const ready = stageChips(full({ status: "done", instantInstalled: false, installDone: true }, { install: stage("done") }));
    expect(ready.map((c) => `${c.id}:${c.state}`)).toEqual(["idle:ready", "talking:ready", "improving:ready"]);
  });
});

import { stateList } from "./packStages";
describe("COMP-23 stateList: one typed list of the six states", () => {
  test("six keys in order; idle-family states follow the idle stage; happy and surprised are not made yet; video once improved", () => {
    const making = stateList(stageChips(base()));
    expect(making.map((s) => s.key)).toEqual(["idle", "thinking", "listening", "speaking", "happy", "surprised"]);
    expect(making.map((s) => s.status)).toEqual(["making", "making", "making", "making", "not-made", "not-made"]);
    const ready = stateList(stageChips(base({ status: "done", instantInstalled: true, stages: { ...base().stages, instant: stage("done"), talking: stage("done", { report: { cue: "mouth" } }) } })));
    expect(ready.slice(0, 4).every((s) => s.status === "ready" && s.source === "procedural")).toBe(true);
    const video = stateList(stageChips(base({ mode: "full", status: "done", installDone: true, stages: { ...base().stages, install: stage("done") } })));
    expect(video[0]).toMatchObject({ status: "ready", source: "video" }); expect(video[4]).toMatchObject({ status: "not-made" });
  });

  test("a failed talking stage carries the typed reason for the screen; other chips carry none", () => {
    const failed = stageChips(base({ status: "failed", instantInstalled: true, stages: { ...base().stages, instant: stage("done"), talking: stage("failed", { reasons: ["Couldn't make it talk: no face was found. The picture still idles and nods."], report: { cue: "nod", code: "no_face" } }) } }));
    expect(failed[1]).toMatchObject({ state: "failed", code: "no_face", viewable: true }); expect(failed[0]!.code).toBeNull(); expect(failed[2]!.code).toBeNull();
  });
});
