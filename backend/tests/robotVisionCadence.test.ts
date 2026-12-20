import { beforeEach, describe, expect, test } from "bun:test";
import {
  __resetRobotVisionForTests,
  __setCaptionForTests,
  __setLookForTests,
  acceptFrame,
  acceptSpeakingFrame,
  MIN_FRAME_INTERVAL_MS,
  SCENE_FRAME_INTERVAL_MS,
} from "@/lib/robotVision";

const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0xff, 0xd9]);

beforeEach(() => {
  __resetRobotVisionForTests();
  __setLookForTests(null);
  __setCaptionForTests(async () => "A quiet room.");
});

describe("robot vision cadence", () => {
  test("pins the scene and general picture floors", () => {
    expect(SCENE_FRAME_INTERVAL_MS).toBe(4_000);
    expect(MIN_FRAME_INTERVAL_MS).toBe(300);
  });

  test("accepts a speaking picture inside the scene interval", async () => {
    const deviceId = "cadence-device";
    const scene = await acceptFrame({
      deviceId,
      bytes: JPEG,
      people: null,
      brightness: "unknown",
      purpose: "scene",
      now: 1_000_000,
    });
    expect(scene.ok).toBe(true);

    expect(await acceptSpeakingFrame(deviceId, JPEG)).toBeNull();
  });
});
