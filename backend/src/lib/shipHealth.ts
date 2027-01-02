// SHIP-FIX-1: data/ is 0700 and owned by the service account (PC-GRANTS-01 slice 0), so ship.sh and release-home.sh cannot read hub.db or
// the launchd log. The running hub reports the same facts here. Numbers only, no names, so it needs no sign-in. ship.sh looks for this file
// in the commit it ships to know the hub will answer. The dev lease broker (scripts/jobs/lease.ts) reads family_active to yield to chat.
import { anyFloorOpen } from "@/lib/robotFloor";
import { sqlite } from "@/db";
import { CURRENT_SCHEMA_VERSION } from "@/db/schema-version";
import { appLoadProblems } from "@/lib/apps";
import { familyActiveCount } from "@/lib/familyActivity";
import { listPackageIds } from "@/lib/plugins";

export function shipHealth(): { schema_version: number; migrations: number; apps_refused: number; family_active: number; robot_floor_open: number } {
  const { n } = sqlite.query("SELECT count(*) AS n FROM __drizzle_migrations").get() as { n: number };
  const apps_refused = listPackageIds().filter((id) => (appLoadProblems(id)?.length ?? 0) > 0).length;
  return { schema_version: CURRENT_SCHEMA_VERSION, migrations: n, apps_refused, family_active: familyActiveCount(), robot_floor_open: anyFloorOpen() ? 1 : 0 }; // robot_floor_open: someone is talking with a robot right now, so ship.sh waits
}
