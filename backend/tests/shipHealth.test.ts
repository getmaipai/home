// SHIP-FIX-1: data/ is closed to the account that ships, so the running hub reports what ship.sh used to read from it.
import { describe, expect, test } from "bun:test";
import { app } from "@/app";
import { CURRENT_SCHEMA_VERSION } from "@/db/schema-version";

describe("GET /api/health/ship", () => {
  test("answers without a sign-in with the schema, the applied migrations and the refused apps", async () => {
    const res = await app.request("/api/health/ship", { headers: { host: "localhost" } });
    expect(res.status).toBe(200);
    const facts = (await res.json()) as Record<string, number>;
    expect(Object.keys(facts).sort()).toEqual(["apps_refused", "family_active", "migrations", "schema_version"]);
    expect(facts.schema_version).toBe(CURRENT_SCHEMA_VERSION);
    expect(facts.migrations).toBeGreaterThan(0);
    expect(facts.apps_refused).toBe(0);
    expect(facts.family_active).toBe(0);
  });
});
