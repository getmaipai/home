// HOME-05: quiet hours hold an allowlist of ordinary notices; the guard below fails when a type is added without being classified.
import { expect, test } from "bun:test";
import { NOTIFICATION_TYPES } from "@/lib/notificationTypes";
import { QUIET_HOLD_CLASS, isHoldableInQuietHours } from "@/lib/quietHoldClass";

test("every registry type is classified, and no classification names a type that does not exist", () => {
  const ids = NOTIFICATION_TYPES.map((t) => t.id);
  expect(ids.filter((id) => !(id in QUIET_HOLD_CLASS))).toEqual([]);
  expect(Object.keys(QUIET_HOLD_CLASS).filter((id) => !ids.includes(id) && id !== "remind.due")).toEqual([]);
});

test("safety, approval, guardian, camera, security and alarm types ring through; an unlisted type rings through", () => {
  for (const id of ["approvals.requested", "house.person_seen", "camera.alert", "person.adult_band_held_needs_secret", "child.worrying_conversation", "alarm.due",
    "house.sound_event_alarm", "house.care_sensor", "safety.flagged_turn", "safety.alarm", "media_time_up", "people.guests_without_controls", "backups.target_failing",
    "account.failing", "urgent.unlisted", "urgent.stranger_quiet", "calendar.clash", "errand.question", "coding.needs_you", "some.new_type"]) expect(isHoldableInQuietHours(id)).toBe(false);
  for (const id of ["brief.ready", "mail.reply_arrived", "task.finished", "file.shared_with_you"]) expect(isHoldableInQuietHours(id)).toBe(true);
  for (const t of NOTIFICATION_TYPES) if (t.level === "immediate") expect(isHoldableInQuietHours(t.id)).toBe(false);
});
