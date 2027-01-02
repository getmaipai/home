// SHIP-FIX-1: data/ is closed to the account that ships, so the running hub reports what ship.sh used to read from it.
import { floorFor } from "@/lib/robotFloor";
import { beforeEach, describe, expect, test } from "bun:test";
import { app } from "@/app";
import { CURRENT_SCHEMA_VERSION } from "@/db/schema-version";
import { __resetFamilyActivityForTests } from "@/lib/familyActivity";

describe("GET /api/health/ship", () => {
  // In one process an earlier file's turn can still be counted; this test is about the facts, not that count.
  beforeEach(() => __resetFamilyActivityForTests());
  test("answers without a sign-in with the schema, the applied migrations and the refused apps", async () => {
    const res = await app.request("/api/health/ship", { headers: { host: "localhost" } });
    expect(res.status).toBe(200);
    const facts = (await res.json()) as Record<string, number>;
    expect(Object.keys(facts).sort()).toEqual(["apps_refused", "family_active", "migrations", "robot_floor_open", "schema_version"]);
    expect(facts.schema_version).toBe(CURRENT_SCHEMA_VERSION);
    expect(facts.migrations).toBeGreaterThan(0);
    expect(facts.apps_refused).toBe(0);
    expect(facts.family_active).toBe(0);
    expect(facts.robot_floor_open).toBe(0);
    floorFor("rivet").wake();
    expect(((await (await app.request("/api/health/ship")).json()) as Record<string, number>).robot_floor_open).toBe(1);
    floorFor("rivet").close("dismissed");
  });
});
