import { describe, expect, test } from "bun:test";
import { pendingReleaseRows } from "@/apps/settings/updatesData";
import { updatesItemStatus, updatesRailDestination } from "@/shell/usePendingUpdates";
import type { UpdateProjection } from "@/lib/api";

const base = { installed: "sha-3e0ed8b", latest: "v0.2.181", summary: "notes", url: "https://example.com/r", checkedAt: null, error: null, stack: null, stackError: null, reference: null, referenceError: null, robots: [], robotsError: null } as unknown as UpdateProjection;

describe("pending Home and Stack updates", () => {
  test("nothing pending: no rail entry, no mark", () => {
    const pending = pendingReleaseRows({ ...base, updateAvailable: false });
    expect(pending).toEqual([]);
    expect(updatesRailDestination(pending)).toEqual([]);
    expect(updatesItemStatus(pending)).toBeUndefined();
  });

  test("a sha-labeled hub that runs newer than the latest tag is not nagged (the hub's verdict decides)", () => {
    expect(pendingReleaseRows({ ...base, updateAvailable: false })).toEqual([]);
  });

  test("Home and Stack both pending: one rail entry to /updates with an amber mark naming both", () => {
    const pending = pendingReleaseRows({ ...base, updateAvailable: true, stackSelf: { managed: true, managed_reason: null, checks_enabled: true, installed: "v0.3.1", available: "v0.3.2", available_since: null, last_checked: null, previous: null, notes: "Fixes", notesUrl: null } });
    expect(pending.map((row) => row.kind)).toEqual(["app", "stack"]);
    expect(pending[1]!.notes).toBe("Fixes");
    expect(updatesRailDestination(pending)).toEqual([{ id: "/updates", label: "Update available", icon: "refresh-cw", href: "/updates", group: "main" }]);
    const status = updatesItemStatus(pending)!;
    expect(status.level).toBe("degraded");
    expect(status.title).toContain("MaiPai Home");
    expect(status.title).toContain("MaiPai Stack");
  });
});
