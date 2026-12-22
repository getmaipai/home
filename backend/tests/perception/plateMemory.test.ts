import { describe, expect, test, beforeEach } from "bun:test";
import { readFileSync } from "node:fs";
import { dataDir } from "@/lib/paths";
import { sqlite } from "@/db";
import { resetDb } from "../reset-db";
import { normalizePlate, recordPlateVisit, lookupPlate, listPlates, labelPlate, forgetPlate, pruneUnlabeledPlates } from "@/lib/perception/plateMemory";

beforeEach(() => resetDb());

describe("plate memory", () => {
  test("normalizes and bounds plate text", () => {
    expect(normalizePlate(" ab-12 c ")).toBe("AB12C");
    expect(normalizePlate("A")).toBeNull();
    expect(normalizePlate("12345678901")).toBeNull();
  });
  test("counts one visit per event id", () => {
    const a = recordPlateVisit("zx-9123", "source-frigate-drive", "event-a", 1_800_000_000_000);
    expect(a!.kind).toBe("unknown");
    recordPlateVisit("ZX9123", "source-frigate-drive", "event-a", 1_800_000_001_000);
    expect(lookupPlate("ZX9123")?.visits).toBe(1);
    recordPlateVisit("ZX9123", "source-frigate-drive", "event-b", 1_800_000_002_000);
    expect(lookupPlate("ZX9123")?.visits).toBe(2);
    labelPlate(a!.id, { label: "Willow's hatchback", kind: "household", owner_id: null });
    expect(lookupPlate("ZX9123")).toMatchObject({ label: "Willow's hatchback", kind: "household" });
    sqlite.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    expect(readFileSync(`${dataDir}/hub.db`).includes(Buffer.from("ZX9123"))).toBe(false);
  });
  test("forget removes row and prune removes only old unlabeled plates", () => {
    const old = recordPlateVisit("OLD123", "cam", "old-event", 1_700_000_000_000);
    const keep = recordPlateVisit("KEEP23", "cam", "keep-event", 1_700_000_000_000);
    labelPlate(keep!.id, { label: "Car", kind: "household", owner_id: null });
    expect(pruneUnlabeledPlates(1_700_000_000_000 + 31 * 86400000)).toBe(1);
    expect(listPlates().map(p => p.id)).toEqual([keep!.id]);
    forgetPlate(keep!.id);
    expect(lookupPlate("KEEP23")).toBeNull();
  });
});
