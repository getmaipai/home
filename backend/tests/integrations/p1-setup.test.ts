// INTEG-P1 (design 2026-12-22 section 4, P1): the shared setup framework on fakes. No LAN addresses: hosts are names like ha.test.
import { beforeEach, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { integrations } from "@/db/schema";
import { listInstances } from "@/lib/connectors/instances";
import { __resetDiscoveryForTests, __setDiscoveryDepsForTests, listCards, runDiscovery } from "@/lib/connectors/discovery";
import { __setHaApiForTests, type HaApi } from "@/lib/connectors/definitions/homeAssistant";
import { __setSetupDepsForTests } from "@/lib/connectors/setup";
import { __resetSettingsCacheForTests, getHouseholdSettingValue, setHouseholdSettingValue } from "@/lib/settings";
import { __reloadRegistryForTests } from "@/lib/settingsRegistry";
import { TestClient } from "../client";
import { resetDb } from "../reset-db";

const UUID = "0f6c1a52-test-uuid-main-house";
const announce = (host: string, uuid = UUID) => ({ name: "Home Assistant", host, port: 8123, addresses: [] as string[], txt: { uuid, location_name: "Main house", version: "2026.12.1", base_url: "", internal_url: "" } });
let zeroconfNow: ReturnType<typeof announce>[] = [];
let user = { name: "viewer", is_admin: false, is_owner: false };
let seenTokens: string[] = [];
let loginOk = true;

const fakeHa: HaApi = {
  async config(conn) { seenTokens.push(conn.token); return loginOk ? { ok: true, uuid: UUID, version: "2026.12.1", location_name: "Main house" } : { ok: false, problem: "bad_login" }; },
  async currentUser(conn) { seenTokens.push(conn.token); return loginOk ? { ok: true, ...user } : { ok: false, problem: "bad_login" }; },
};

let client: TestClient;
beforeEach(async () => {
  resetDb(); __reloadRegistryForTests(); __resetSettingsCacheForTests(); __resetDiscoveryForTests();
  zeroconfNow = [announce("ha.test")]; user = { name: "viewer", is_admin: false, is_owner: false }; seenTokens = []; loginOk = true;
  __setDiscoveryDepsForTests({ zeroconf: async (serviceType) => serviceType === "home-assistant" ? zeroconfNow : [] });
  __setHaApiForTests(fakeHa);
  __setSetupDepsForTests({ allowAnyAddress: true });
  client = new TestClient();
  await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
});

const cards = async () => ((await (await client.get("/api/integrations?refresh=1")).json()) as { discovered: Array<{ id: string; type: string; unique_id: string; address: string; label: string }> }).discovered;
const rows = () => db.select().from(integrations).where(eq(integrations.type, "home_assistant")).all();

describe("integrations setup framework (P1)", () => {
  test("zeroconf announce shows one card", async () => {
    zeroconfNow = [announce("ha.test"), announce("ha.test")];
    const found = await cards();
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ type: "home_assistant", unique_id: UUID, label: "Main house", address: "http://ha.test:8123" });
    expect(listCards()).toHaveLength(1);
  });

  test("same uuid updates address", async () => {
    await cards();
    zeroconfNow = [announce("ha2.test")];
    const moved = await cards();
    expect(moved).toHaveLength(1);
    expect(moved[0]!.address).toBe("http://ha2.test:8123");
    const made = await client.post(`/api/integrations/discovered/${encodeURIComponent(moved[0]!.id)}/confirm`, { token: "tok-secret" });
    expect(made.status).toBe(200);
    zeroconfNow = [announce("ha3.test")];
    expect(await cards()).toHaveLength(0);
    expect(rows()).toHaveLength(1);
    expect(rows()[0]!.address).toBe("http://ha3.test:8123");
  });

  test("no instance without confirm", async () => {
    expect(await cards()).toHaveLength(1);
    await runDiscovery();
    expect(rows()).toHaveLength(0);
    expect(listInstances("home_assistant").every((item) => item.virtual)).toBe(true);
    loginOk = false;
    const [card] = await cards();
    const refused = await client.post(`/api/integrations/discovered/${encodeURIComponent(card!.id)}/confirm`, { token: "wrong" });
    expect(refused.status).toBe(400);
    expect(rows()).toHaveLength(0);
    loginOk = true;
    const made = await client.post(`/api/integrations/discovered/${encodeURIComponent(card!.id)}/confirm`, { token: "tok-secret" });
    expect(made.status).toBe(200);
    expect(await made.text()).not.toContain("tok-secret");
    expect(rows()).toHaveLength(1);
    expect(JSON.parse(rows()[0]!.options)).toMatchObject({ unique_id: UUID });
    expect(getHouseholdSettingValue("home.access_token")).toBe("tok-secret");
    expect(await cards()).toHaveLength(0);
  });

  test("ignore hides the card", async () => {
    const [card] = await cards();
    expect((await client.post(`/api/integrations/discovered/${encodeURIComponent(card!.id)}/ignore`)).status).toBe(200);
    expect(await cards()).toHaveLength(0);
    expect(rows()).toHaveLength(0);
  });

  test("admin HA user warns over-privileged", async () => {
    const [card] = await cards();
    const made = (await (await client.post(`/api/integrations/discovered/${encodeURIComponent(card!.id)}/confirm`, { token: "tok-secret" })).json()) as { instance: string };
    const calm = (await (await client.post(`/api/integrations/home_assistant/${made.instance}/test`)).json()) as { ok: boolean; role: string; over_privileged?: string; problem?: string; message: string };
    expect(calm).toMatchObject({ ok: true, role: "user" });
    expect(calm.over_privileged).toBeUndefined();
    user = { name: "Sage", is_admin: true, is_owner: false };
    const warned = (await (await client.post(`/api/integrations/home_assistant/${made.instance}/test`)).json()) as { ok: boolean; role: string; over_privileged?: string; problem?: string; message: string };
    expect(warned).toMatchObject({ ok: true, role: "admin", problem: "over_privileged" });
    expect(warned.over_privileged).toContain("admin");
    expect(warned.message).toContain("Sage");
  });

  test("legacy home keys still work", async () => {
    setHouseholdSettingValue("home.base_url", "http://ha.test:8123");
    setHouseholdSettingValue("home.access_token", "legacy-token");
    const listed = (await (await client.get("/api/integrations")).json()) as { instances: Array<{ type: string; instance: string; virtual: boolean; address: string }> };
    expect(listed.instances).toContainEqual(expect.objectContaining({ type: "home_assistant", instance: "default", virtual: true, address: "http://ha.test:8123" }));
    const tested = (await (await client.post("/api/integrations/home_assistant/default/test")).json()) as { ok: boolean };
    expect(tested.ok).toBe(true);
    expect(seenTokens).toContain("legacy-token");
    expect(rows()).toHaveLength(0);
  });
});
