import { expect, test } from "bun:test";
import { pushAllowed } from "@/lib/pushAllowed";

test("a closed-browser push needs opt-in, a device and a grown person or guardian approval", () => {
  expect(pushAllowed({ optedIn: true, devices: 1, child: false, guardianAllowed: false })).toBe(true);
  expect(pushAllowed({ optedIn: false, devices: 1, child: false, guardianAllowed: true })).toBe(false);
  expect(pushAllowed({ optedIn: true, devices: 0, child: false, guardianAllowed: true })).toBe(false);
  expect(pushAllowed({ optedIn: true, devices: 1, child: true, guardianAllowed: false })).toBe(false);
  expect(pushAllowed({ optedIn: true, devices: 1, child: true, guardianAllowed: true })).toBe(true);
});
