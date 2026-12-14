import { beforeEach, describe, expect, test } from "bun:test";
import { beginTvObservation, clearLearnedTv, expireLearnedTv, forgetLearnedTv, observeTvDirection, TV_QUIET_MS } from "./robotTvLearning";

beforeEach(clearLearnedTv);
const sample = (now: number, extra = {}) => observeTvDirection({ deviceId: "robot", direction: 0.02, background: true, now, ...extra });
function learn() { for (let i = 0; i < 10; i++) sample(i * 30_000); }
describe("automatic TV direction aggregates", () => {
  test("learns only repeated narrow background speech over minutes", () => {
    for (let i = 0; i < 9; i++) expect(sample(i * 30_000, { direction: i % 2 ? 2 * Math.PI - 0.02 : 0.02 })).toBe(false);
    expect(sample(270_000)).toBe(true);
  });
  test("camera/media evidence strengthens but never replaces repetition and elapsed time", () => {
    for (let i = 0; i < 7; i++) expect(sample(i * 30_000, { corroborated: true })).toBe(false);
    expect(sample(210_000, { corroborated: true })).toBe(true);
    clearLearnedTv();
    for (let i = 0; i < 100; i++) expect(sample(i, { corroborated: true })).toBe(false);
  });
  test("spread, directed speech, and uncertainty cannot become a TV", () => {
    for (let i = 0; i < 20; i++) expect(sample(i * 30_000, { direction: i % 2 ? 1 : 2 })).toBe(false);
    for (let i = 0; i < 20; i++) expect(sample(i * 30_000, { background: false })).toBe(false);
    learn();
    expect(sample(280_000, { direction: undefined })).toBe(false);
    expect(sample(300_000)).toBe(false);
  });
  test("forgets after quiet, a person, movement invalidation, or restart", () => {
    for (const reset of [() => expireLearnedTv(270_000 + TV_QUIET_MS), () => sample(280_000, { person: true }), () => forgetLearnedTv("robot"), clearLearnedTv]) {
      clearLearnedTv(); learn(); reset();
      expect(sample(500_000)).toBe(false);
    }
  });
  test("a delayed assessment cannot resurrect a forgotten direction", () => {
    const pending = beginTvObservation("robot");
    forgetLearnedTv("robot");
    expect(pending()).toBe(false);
    const older = beginTvObservation("robot");
    const newer = beginTvObservation("robot");
    expect(older()).toBe(false);
    expect(newer()).toBe(true);
  });
  test("devices never share learned directions", () => {
    learn();
    expect(sample(300_000, { deviceId: "another" })).toBe(false);
  });
});
