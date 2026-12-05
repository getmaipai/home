// ISOLATION-01: the Stack reports stage "paused" for a song whose worker is stopped while chat is working;
// the song card says so through its existing stage line (rule S6, no new surface).
import { expect, test } from "bun:test";
import { musicStageIndex, musicStageLabel } from "@/routes/music";
import type { MusicJob } from "@/lib/music/types";

const job = (patch: Partial<MusicJob>): MusicJob => ({ state: "running", stage: "planning", position: null, ...patch }) as MusicJob;

test("the Stack's known stages have plain, distinct labels without repeating the kit heading", () => {
  const labels = [
    musicStageLabel(job({ stage: "loading" })), musicStageLabel(job({ stage: "planning" })),
    musicStageLabel(job({ stage: "making" })), musicStageLabel(job({ stage: "mixing" })),
    musicStageLabel(job({ stage: "decoding" })), musicStageLabel(job({ stage: "paused" })),
  ];
  expect(labels.every(Boolean)).toBe(true);
  expect(new Set(labels).size).toBe(labels.length);
  expect(labels).not.toContain("Making your song");
  expect(musicStageLabel(job({ stage: "loading" }))).toBe("Loading");
  expect(musicStageLabel(job({ stage: "starting" }))).toBe("Loading");
  expect(musicStageLabel(job({ stage: "planning" }))).toBe("Planning");
  expect(musicStageLabel(job({ stage: "lm" }))).toBe("Planning");
  expect(musicStageLabel(job({ stage: "making" }))).toBe("Making");
  expect(musicStageLabel(job({ stage: "dit" }))).toBe("Making");
  expect(musicStageLabel(job({ stage: "vae" }))).toBe("Mixing");
  expect(musicStageLabel(job({ stage: "mixing" }))).toBe("Finishing");
  expect(musicStageLabel(job({ stage: "encoding" }))).toBe("Finishing");
  expect(musicStageLabel(job({ state: "queued", stage: "queued", position: 2 }))).toContain("number 2 in line");
  expect(musicStageLabel(job({ state: "queued", stage: "longer" }))).toBe("Making it longer so every line fits");
});

test("missing and completed stages do not show a fallback label", () => {
  expect(musicStageLabel(job({ stage: null }))).toBe("");
  expect(musicStageLabel(job({ stage: undefined }))).toBe("");
  expect(musicStageLabel(job({ state: "done", stage: "ready" }))).toBe("");
});

test("every Stack and YuE2 worker stage has a label and card index", () => {
  // Stack backend/src/lib/genProgress.ts MUSIC_STAGES and routes/musicGenerations.ts status schema.
  const stackStages: Array<[string, string, number]> = [
    ["load", "Loading", 1], ["plan", "Planning", 2], ["music", "Making", 3], ["mix", "Mixing", 4], ["save", "Finishing", 5],
  ];
  // YuE2 worker emits load, plan, music, mix and save (backend/src/music/yue2_worker.py).
  const yue2Stages: Array<[string, string, number]> = [
    ["load", "Loading", 1], ["plan", "Planning", 2], ["music", "Making", 3], ["mix", "Mixing", 4], ["save", "Finishing", 5],
  ];
  for (const [stage, label, index] of [...stackStages, ...yue2Stages]) {
    expect(musicStageLabel(job({ id: `label-${stage}`, stage }))).toBe(label);
    expect(musicStageIndex(job({ id: `index-${stage}`, stage }))).toBe(index);
  }
});

test("music card stage indexes cover Stack aliases, queued and done, and unknown stages keep their last index", () => {
  const aliases: Array<[string, number]> = [
    ["load", 1], ["loading", 1], ["starting", 1], ["plan", 2], ["lm", 2], ["planning", 2], ["dit", 3], ["making", 3], ["music", 3], ["generating", 3], ["vae", 4], ["decoding", 4], ["mix", 4], ["mixing", 5], ["encoding", 5], ["save", 5], ["saving", 5],
  ];
  expect(musicStageIndex(job({ id: "queued", state: "queued", stage: "queued" }))).toBe(0);
  for (const [stage, index] of aliases) expect(musicStageIndex(job({ id: `stage-${stage}`, stage }))).toBe(index);
  expect(musicStageIndex(job({ id: "unknown-stage", stage: "making" }))).toBe(3);
  expect(musicStageIndex(job({ id: "unknown-stage", stage: "new-stack-stage" }))).toBe(3);
  expect(musicStageIndex(job({ id: "done-stage", state: "done", stage: "ready" }))).toBe(5);
});
