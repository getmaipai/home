// MODES-DEFAULTS-01: the level a feature runs at when nobody says comes from the Stack's feature record. An old household Boost moves to a pin once.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { db } from "@/db";
import { settingsValues } from "@/db/schema";
import { __resetFeatureLevelsForTests, ensureFeatureLevelsMigrated, featureLevel, featurePin, oldBoostFeatures, qualityOfLevel, refreshFeatureLevels } from "@/lib/featureLevels";
import { allowedQuality, authorizeTier, pinnedRequestTier } from "@/lib/tiers";
import type { PersonRow } from "@/types";
import { householdPictureQuality } from "@/lib/pictures/policy";
import { householdVideoQuality } from "@/lib/videos/policy";
import { __setChoicesFetchForTests } from "@/lib/stackChoicesForward";
import { resetDb } from "./reset-db";

let calls: Array<{ method: string; path: string; body: unknown }> = [];
let records: Array<Record<string, unknown>> = [];
const store = (key: string, value: unknown) => db.insert(settingsValues).values({ scope: "household", key, value: JSON.stringify(value), hlc: "h", source: "test", setBy: null, updatedAt: new Date().toISOString() }).run();

beforeEach(() => {
  resetDb(); __resetFeatureLevelsForTests(); calls = [];
  records = [{ feature: "pictures", level: "standard", pinned: false }, { feature: "video", level: "standard", pinned: false }];
  __setChoicesFetchForTests((async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input)); const method = init?.method ?? "GET";
    calls.push({ method, path: url.pathname, body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined });
    if (method === "PUT") { const feature = url.pathname.split("/").pop()!; records = records.map((r) => (r.feature === feature ? { ...r, level: "boost", pinned: true } : r)); return Response.json({}); }
    return Response.json({ modes: records });
  }) as never);
});
afterEach(() => { __setChoicesFetchForTests(null); __resetFeatureLevelsForTests(); });

describe("the level nobody names", () => {
  test("is Standard until the Stack says otherwise, and Boost is the detailed maker", () => {
    expect(featureLevel("pictures")).toBe("standard");
    expect(householdPictureQuality()).toBe("quick"); expect(householdVideoQuality()).toBe("quick");
    __resetFeatureLevelsForTests({ pictures: "boost" });
    expect(householdPictureQuality()).toBe("detailed"); expect(householdVideoQuality()).toBe("quick");
    expect(qualityOfLevel("max")).toBe("quick");
  });

  test("a refresh reads the Stack's records, and a Stack that cannot answer keeps the last known level", async () => {
    records = [{ feature: "video", level: "boost", pinned: true }];
    await refreshFeatureLevels();
    expect(featureLevel("video")).toBe("boost");
    __setChoicesFetchForTests((async () => { throw new TypeError("fetch failed"); }) as never);
    await refreshFeatureLevels().catch(() => undefined);
    expect(featureLevel("video")).toBe("boost");
  });
});

describe("an old household Boost becomes a Stack pin once", () => {
  test("the retired tier value or an older detailed quality counts, a plain default does not", () => {
    expect(oldBoostFeatures()).toEqual([]);
    store("generation.picture_tier", "boost");
    store("generation.video_quality", "detailed");
    expect(oldBoostFeatures()).toEqual(["pictures", "video"]);
  });

  test("pins each Boost, skips a feature an admin already pinned, drops the old rows, and sends nothing the second time", async () => {
    store("generation.picture_tier", "boost"); store("generation.video_tier", "boost");
    records = [{ feature: "pictures", level: "standard", pinned: false }, { feature: "video", level: "standard", pinned: true }];
    expect(await ensureFeatureLevelsMigrated()).toBe(true);
    expect(calls.filter((c) => c.method === "PUT")).toEqual([{ method: "PUT", path: "/stack/v1/modes/pictures", body: { level: "boost", pinned: true, held_by: "migration" } }]);
    expect(db.select().from(settingsValues).all().filter((r) => r.key.endsWith("_tier"))).toEqual([]);
    calls = [];
    expect(await ensureFeatureLevelsMigrated()).toBe(true);
    expect(calls).toEqual([]);
  });
});

describe("a pin keeps a feature at its level (PIN-SAFETY-01)", () => {
  const owner = { id: "p-owner", role: "owner" } as PersonRow;
  const adult = { id: "p-adult", role: "adult" } as PersonRow;

  test("featurePin is the pinned level and null for an automatic feature", async () => {
    records = [{ feature: "pictures", level: "boost", pinned: true }, { feature: "video", level: "standard", pinned: false }];
    await refreshFeatureLevels();
    expect(featurePin("pictures")).toBe("boost");
    expect(featurePin("video")).toBeNull();
    expect(pinnedRequestTier("pictures")).toBe("boost");
    expect(pinnedRequestTier("video")).toBeNull();
    expect(pinnedRequestTier("chat")).toBeNull();
  });

  test("a request cannot go below or above the pin, for a person who may use that level", () => {
    __resetFeatureLevelsForTests({ pictures: "boost" });
    expect(authorizeTier({ person: owner, category: "pictures", requested: "standard" }).tier).toBe("boost");
    expect(allowedQuality(owner, "pictures", "quick")).toBe("detailed");
    __resetFeatureLevelsForTests({ pictures: "standard" });
    expect(authorizeTier({ person: owner, category: "pictures", requested: "boost" }).tier).toBe("standard");
    expect(allowedQuality(owner, "pictures", "detailed")).toBe("quick");
    __resetFeatureLevelsForTests();
    expect(authorizeTier({ person: owner, category: "pictures", requested: "boost" }).tier).toBe("boost");
  });

  test("the age and permission gates still outrank a pin", () => {
    __resetFeatureLevelsForTests({ video: "max" });
    const child = { id: "p-kid", role: "child" } as PersonRow;
    expect(authorizeTier({ person: child, category: "video", requested: "standard" }).tier).toBe("standard");
    const guest = { id: "p-guest", role: "guest" } as PersonRow;
    expect(authorizeTier({ person: guest, category: "video", requested: "standard" }).tier).toBe("standard");
    expect(authorizeTier({ person: adult, category: "video", requested: "standard" }).tier).not.toBe("max");
  });
});
