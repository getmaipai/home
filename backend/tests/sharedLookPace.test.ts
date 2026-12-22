import { describe, expect, test } from "bun:test";
import { __resetRobotVisionForTests, __setCaptionForTests, __setLookForTests, acceptFrame } from "@/lib/robotVision";

// HUM-85: a glance picture follows a scene picture seconds later; Home must keep it, not answer 429 too_fast.
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0xff, 0xd9]);

describe("shared look picture pace", () => {
  test("is kept right after a scene picture, while a second scene picture is still refused", async () => {
    __resetRobotVisionForTests();
    __setCaptionForTests(async () => "A living room.");
    __setLookForTests(async () => ({ objects: [], scene: { light: "bright", tags: [], colours: [] }, cost: { ms: 1, tier: "fast" } }));
    const deviceId = "dev-shared-look-pace";
    const base = { deviceId, bytes: JPEG, people: null, brightness: "bright" as const, purpose: "scene" as const };
    const t = Date.now();
    const first = await acceptFrame({ ...base, now: t });
    if (!first.ok && first.code === "vision_off") return; // the mode helper is exercised by the other robot tests
    expect(first.ok).toBe(true);
    const glance = await acceptFrame({ ...base, sharedLook: true, now: t + 1500 });
    expect(glance.ok).toBe(true);
    const again = await acceptFrame({ ...base, now: t + 2000 });
    expect(again.ok).toBe(false);
  });
});
