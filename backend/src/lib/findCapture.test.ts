import { expect, test } from "bun:test";
import { captureFindFrame, armFindCapture, disarmFindCapture } from "@/lib/findCapture";

test("phase2 capture arms, omits person frames, and expires", () => {
  disarmFindCapture();
  armFindCapture(2, 1000);
  const pose = { yaw_deg: 1, pitch_deg: 2, body_yaw_deg: 0, settled: true };
  expect(captureFindFrame({ jpeg: new Uint8Array([1]), pose, person: true, now: 2000 })).toBe(false);
  expect(captureFindFrame({ jpeg: new Uint8Array([1]), pose, person: false, now: 122_000 })).toBe(false);
});
