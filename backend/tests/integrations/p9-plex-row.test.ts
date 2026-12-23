// INTEG-P9 (design 2026-12-22 section 3.4): a finished Plex PIN sign-in leaves one integration row, keyed by the server's machine id.
import { beforeEach, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { integrations } from "@/db/schema";
import { __setPlexPinFetchForTests } from "@/lib/connectors/plexPin";
import { __setSetupDepsForTests } from "@/lib/connectors/setup";
import { setHouseholdSettingValue } from "@/lib/settings";
import { TestClient } from "../client";
import { resetDb } from "../reset-db";

const ADDRESS = "http://plex.test:32400";
let machine = "machine-abc";
const plexFake = (async (input: string | URL | Request, init?: RequestInit) => {
  const url = String(input);
  if (url.includes("/api/v2/pins") && init?.method === "POST") return Response.json({ id: 77, code: "WXYZ", authToken: null });
  if (url.includes("/api/v2/pins/")) return Response.json({ id: 77, code: "WXYZ", authToken: "plex-secret-token" });
  if (url.endsWith("/identity")) return Response.json({ MediaContainer: { machineIdentifier: machine, version: "1.41.0", friendlyName: "Den Plex" } });
  return new Response("{}", { status: 404 });
}) as unknown as typeof fetch;

let client: TestClient;
beforeEach(async () => {
  resetDb(); machine = "machine-abc";
  __setPlexPinFetchForTests(plexFake); __setSetupDepsForTests({ allowAnyAddress: true });
  client = new TestClient();
  await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  setHouseholdSettingValue("household.plex.url", ADDRESS);
});

const signIn = async (): Promise<string> => {
  await client.post("/api/integrations/plex/pin", {});
  const res = await client.post("/api/integrations/plex/pin/77/poll", {});
  return res.text();
};
const rows = () => db.select().from(integrations).where(eq(integrations.type, "plex")).all();

describe("plex sign-in row (P9)", () => {
  test("plex sign-in creates instance row", async () => {
    const body = await signIn();
    expect(JSON.parse(body)).toEqual({ status: "linked" });
    expect(rows().length).toBe(1);
    const row = rows()[0]!;
    expect(row.address).toBe(ADDRESS);
    expect(JSON.parse(row.options).unique_id).toBe("machine-abc");
    expect(JSON.stringify(row)).not.toContain("plex-secret-token");
    expect(body).not.toContain("plex-secret-token");
  });

  test("plex sign-in creates instance row: a second sign-in updates, never duplicates", async () => {
    await signIn();
    setHouseholdSettingValue("household.plex.url", "http://plex2.test:32400");
    await signIn();
    expect(rows().length).toBe(1);
    expect(rows()[0]!.address).toBe("http://plex2.test:32400");
  });

  test("plex sign-in creates instance row: no address and no server means no row, still linked", async () => {
    setHouseholdSettingValue("household.plex.url", "");
    expect(JSON.parse(await signIn())).toEqual({ status: "linked" });
    expect(rows().length).toBe(0);
  });
});
