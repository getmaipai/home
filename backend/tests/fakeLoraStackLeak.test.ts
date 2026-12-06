// A test file that installs the video or picture fake and never restores it must not leave its styles for the next file in the shard.
import { afterAll, describe, expect, test } from "bun:test";
import { legacyLoraCountForTests, registerLegacyLoras } from "./helpers/fakeLoraStack";

describe("the per-media fakes do not leak styles across files", () => {
  test("the preload's end-of-file reset drops a registered legacy provider", () => {
    registerLegacyLoras("video", () => [{ id: "lora-leak-probe", name: "Probe", classification: "all-ages" }]);
    expect(legacyLoraCountForTests()).toBe(1);
    (globalThis as { __maipaiResetLegacyLoras?: () => void }).__maipaiResetLegacyLoras?.();
    expect(legacyLoraCountForTests()).toBe(0);
  });
  afterAll(() => { registerLegacyLoras("video", null); });
});
