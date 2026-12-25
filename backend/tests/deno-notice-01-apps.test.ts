// DENO-NOTICE-01: without Deno the Deno-backed apps are off; the apps route says so instead of letting them vanish.
import { afterEach, beforeEach, expect, test } from "bun:test";
import { __resetAppCachesForTests } from "@/lib/apps";
import { runSmoke, setDenoLookupForTest } from "@/lib/smoke";
import { TestClient } from "./client";
import { owner } from "./support/testAuth";
import { resetDb } from "./reset-db";

beforeEach(() => resetDb());
afterEach(() => { setDenoLookupForTest(null); __resetAppCachesForTests(); });

type Off = { notice: string | null; apps: Array<{ package: string; label: string }> };

test("Deno missing: the apps route lists what is off and why, and the list is empty when Deno is back", async () => {
  const { client } = await owner();
  setDenoLookupForTest(() => null);
  for (const id of ["audio", "news", "sports"]) await runSmoke(id);
  const res = await client.get("/api/apps/off");
  expect(res.status).toBe(200);
  const body = (await res.json()) as Off;
  expect(body.notice).toBe("Music, News, Sports and Almanac are off until Deno is installed. Run the installer again; it installs Deno.");
  expect(body.apps.map((a) => a.package)).toContain("news");
  // the off apps are still not launchable from the main list
  const list = (await (await client.get("/api/apps")).json()) as Array<{ package: string }>;
  expect(list.some((a) => a.package === "news")).toBe(false);

  setDenoLookupForTest(() => "/usr/bin/deno");
  await runSmoke("news");
  await runSmoke("sports");
  await runSmoke("audio");
  const after = (await (await client.get("/api/apps/off")).json()) as Off;
  expect(after.notice).toBeNull();
  expect(after.apps).toHaveLength(0);
});

test("signed out gets 401", async () => {
  expect((await new TestClient().get("/api/apps/off")).status).toBe(401);
});
