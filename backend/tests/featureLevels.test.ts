// MODES-DEFAULTS-01: the level a feature runs at when nobody says comes from the Stack's feature record. An old household Boost moves to a pin once.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { db } from "@/db";
import { settingsValues } from "@/db/schema";
import { __resetFeatureLevelsForTests, ensureFeatureLevelsMigrated, featureLevel, oldBoostFeatures, qualityOfLevel, refreshFeatureLevels } from "@/lib/featureLevels";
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
