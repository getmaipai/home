// CODE-NOTIFY-02: the per-type closed-app push flag, kept free of heavy imports so lib/notifications.ts can use it without an import cycle.
import type { NotificationType } from "@/lib/notificationTypes";

/** The person's "Coding sessions" switch (settings/notificationKeys.ts); on by default. */
export const CODING_PUSH_KEY = "coding.person.closed_push";
// coding.session_failed is declared and raised by CODE-NOTIFY-03; it is listed here so that slice adds no second list.
export const CODING_ALERT_TYPES = ["coding.needs_you", "coding.session_done", "coding.session_failed"] as const;

/** Whether a delivery of this type may wake the person's closed browser. A type opts out only with `closedPush: false`; a person may turn coding off. */
export function closedPushWantedFor(type: NotificationType, personSetting: (key: string) => unknown, codeAdmitted: () => boolean = () => true): boolean {
  if (type.closedPush === false) return false;
  if (!(CODING_ALERT_TYPES as readonly string[]).includes(type.id)) return true;
  // A coding alert never pushes once Code is off, paused or no longer the person's (the same check the waiting route makes).
  return personSetting(CODING_PUSH_KEY) !== false && codeAdmitted();
}

