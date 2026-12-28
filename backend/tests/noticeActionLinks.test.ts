import { expect, test } from "bun:test";
import { getNotificationType } from "@/lib/notificationTypes";

test("every notice about something a person can act on links to where they act", () => {
  const want: Record<string, string> = {
    "approvals.requested": "/activity",
    "jobs.admin_stopped": "/activity",
    "watch.triggered": "/scheduled",
    "watch.stuck": "/scheduled",
    "backups.target_failing": "/settings/system/storage",
    "engines.update_available": "/updates",
    "engines.update_applied": "/updates",
    "engines.update_failed": "/updates",
  };
  for (const [id, link] of Object.entries(want)) expect([id, getNotificationType(id)?.link]).toEqual([id, link]);
});
