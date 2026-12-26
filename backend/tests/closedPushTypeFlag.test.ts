// CODE-NOTIFY-02 (architect condition 3): the per-type closed-app flag defaults to true, so every type that pushed before still pushes.
// The coding types carry the privacy flag the notification standard names.
import { describe, expect, test } from "bun:test";
import { NOTIFICATION_TYPES } from "@/lib/notificationTypes";
import { closedPushWantedFor } from "@/lib/closedPushType";

describe("closed-app push flag per type", () => {
  test("every declared type still pushes: the flag is true or absent, never false", () => {
    expect(NOTIFICATION_TYPES.length).toBeGreaterThan(50);
    for (const type of NOTIFICATION_TYPES) {
      expect(type.closedPush, `${type.id} must not opt out of the closed-app push`).not.toBe(false);
      expect(closedPushWantedFor(type, () => undefined), `${type.id}`).toBe(true);
    }
  });
  test("the coding types ask for it and carry the privacy flag", () => {
    for (const id of ["coding.needs_you", "coding.session_done"]) {
      const type = NOTIFICATION_TYPES.find((t) => t.id === id)!;
      expect(type.closedPush).toBe(true);
      expect(type.privacy).toBe(true);
      expect(type.link).toStartWith("/chat");
    }
  });
  test("a person's Coding sessions switch off stops the push for coding types only", () => {
    const off = (key: string) => (key === "coding.person.closed_push" ? false : undefined);
    expect(closedPushWantedFor(NOTIFICATION_TYPES.find((t) => t.id === "coding.needs_you")!, off)).toBe(false);
    expect(closedPushWantedFor(NOTIFICATION_TYPES.find((t) => !t.id.startsWith("coding."))!, off)).toBe(true);
  });
});
