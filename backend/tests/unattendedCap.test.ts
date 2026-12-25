import { beforeEach, describe, expect, test } from "bun:test";
import { db } from "@/db";
import { resetDb } from "./reset-db";
import { unattendedUsage } from "@/db/schema";
import { addSpend, overSpendCap } from "@/lib/spendCap";
import { capReached, recordSpend, usageDay } from "@/lib/unattendedUsage";
import { people } from "@/db/schema";
import { getHouseholdSettingValue } from "@/lib/settings";
import { createErrand, runDueErrands, listErrands } from "@/lib/errands/errand";

beforeEach(() => { resetDb();
  db.insert(people).values({ id: "p1", displayName: "Sage", role: "adult", avatarSeed: "sage", source: "local", createdAt: "2026-12-20T00:00:00Z", updatedAt: "2026-12-20T00:00:00Z", hlc: "0" }).run();
});

describe("unattended usage", () => {
  test("counts each spend dimension for a person and household day", () => {
    recordSpend("p1", { modelCalls: 2, minutes: 3, pages: 4 }, new Date("2026-12-20T12:00:00Z"), "UTC");
    recordSpend("p1", { modelCalls: 1, pages: 2 }, new Date("2026-12-20T13:00:00Z"), "UTC");
    expect(db.select().from(unattendedUsage).all().map(({ modelCalls, minutes, pages }) => ({ modelCalls, minutes, pages }))).toEqual([{ modelCalls: 3, minutes: 3, pages: 6 }]);
  });

  test("uses household local date boundary", () => {
    expect(usageDay(new Date("2026-12-21T04:30:00Z"), "America/New_York")).toBe("2026-12-20");
    expect(usageDay(new Date("2026-12-21T05:30:00Z"), "America/New_York")).toBe("2026-12-21");
  });

  test("an empty or unknown household time zone falls back to the hub zone", () => {
    expect(getHouseholdSettingValue("time.time_zone")).toBe("");
    expect(usageDay(new Date("2026-12-21T12:00:00Z"))).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(capReached("p1", { modelCalls: 60, minutes: 60, pages: 100 })).toBe(false);
  });

  test("zero cap is unlimited", () => {
    expect(overSpendCap(addSpend({ modelCalls: 60, minutes: 60, pages: 100 }, { modelCalls: 1 }), { modelCalls: 0, minutes: 0, pages: 0 })).toEqual([]);
    expect(capReached("p1", { modelCalls: 0, minutes: 0, pages: 0 })).toBe(false);
  });

  test("over-cap errand does not start and returns plain words", async () => {
    recordSpend("p1", { modelCalls: 60 }, new Date(), "UTC");
    await createErrand("p1", "Find a kettle");
    let searched = 0;
    await runDueErrands({ allowed: async () => true, search: async () => { searched++; return []; }, compare: async () => [] });
    expect(searched).toBe(0);
    expect(listErrands("p1")[0]?.error).toContain("Today's limit for background work is used up. It can start again tomorrow.");
  });
});
