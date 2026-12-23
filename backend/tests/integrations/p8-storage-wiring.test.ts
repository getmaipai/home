// INTEG-P8 (design section 3.3 and section 8 F6): the `storage` connector definition and the production adapter factory, on fakes. Hosts are names like nas.test.
import { beforeEach, describe, expect, test } from "bun:test";
import { getDefinition, listDefinitions } from "@/lib/connectors/definitions";
import { __setStorageNetworkForTests } from "@/lib/connectors/definitions/storage";
import { testLine } from "@/lib/connectors/definitions/copy";
import { confirmSetup, __setSetupDepsForTests } from "@/lib/connectors/setup";
import { __setStorageDepsForTests, runStorageTool, storageAdapterConfigured } from "@/lib/household/storage";
import { __resetSettingsCacheForTests, getHouseholdSettingValue } from "@/lib/settings";
import { __reloadRegistryForTests } from "@/lib/settingsRegistry";
import { resetDb } from "../reset-db";

const TB = 1_000_000_000_000;
const ADDRESS = "http://nas.test:5000";
let storageCode = 0;
const dsmFake = (async (input: string | URL | Request) => {
  const q = new URL(String(input)).searchParams; const api = q.get("api");
  if (api === "SYNO.API.Auth") return q.get("passwd") === "pw" ? Response.json({ success: true, data: { sid: "sid-1" } }) : Response.json({ success: false, error: { code: 400 } });
  if (api === "SYNO.DSM.Info") return Response.json({ success: true, data: { model: "DS920+", serial: "SN-TEST-1", version_string: "DSM 7.2.1-69057", uptime: 3600 } });
  if (api === "SYNO.Storage.CGI.Storage") return storageCode === 105 ? Response.json({ success: false, error: { code: 105 } }) : Response.json({ success: true, data: { volumes: [{ id: "volume_1", status: "normal", size: { total: String(8 * TB), used: String(6 * TB) } }] } });
  return Response.json({ success: false, error: { code: 102 } });
}) as unknown as typeof fetch;

let snmpConfigs: Array<Record<string, string>> = [];
const snmpTable: Record<string, Array<{ oid: string; value: string | number }>> = {
  "1.3.6.1.2.1.1.5": [{ oid: "1.3.6.1.2.1.1.5.0", value: "nas-two" }],
  "1.3.6.1.4.1.6574.1.5.2": [{ oid: "1.3.6.1.4.1.6574.1.5.2.0", value: "SN-SNMP-9" }],
  "1.3.6.1.2.1.1.3": [{ oid: "1.3.6.1.2.1.1.3.0", value: 360000 }],
  "1.3.6.1.2.1.1.2": [{ oid: "1.3.6.1.2.1.1.2.0", value: "1.3.6.1.4.1.6574" }],
};

beforeEach(() => {
  resetDb(); __reloadRegistryForTests(); __resetSettingsCacheForTests(); storageCode = 0; snmpConfigs = [];
  __setSetupDepsForTests({ allowAnyAddress: true });
  __setStorageDepsForTests({ audit: () => {} } as never);
  __setStorageNetworkForTests({ fetch: dsmFake, snmp: (config) => { snmpConfigs.push(config); return { walk: async (oid: string) => snmpTable[oid] ?? [] }; } });
});

describe("storage connector (P8)", () => {
  test("registered with its own credential and address settings", () => {
    const def = getDefinition("storage");
    expect(def?.type).toBe("storage");
    expect(listDefinitions().map((item) => item.type)).toContain("storage");
    expect(def?.credentialKey).toBe("household.storage.login");
    expect(def?.addressKey).toBe("household.storage.url");
  });

  test("dsm identity is the serial, never the address", async () => {
    const identity = await getDefinition("storage")!.identify({ address: ADDRESS, token: "reader:pw" });
    expect(identity).toMatchObject({ uniqueId: "SN-TEST-1", label: "DS920+" });
    expect(await getDefinition("storage")!.identify({ address: ADDRESS, token: "reader:wrong" })).toEqual({ problem: "bad_login" });
  });

  test("dsm error 105 says this account cannot read storage health and points at snmpv3", async () => {
    storageCode = 105;
    const result = await getDefinition("storage")!.test({ address: ADDRESS, token: "reader:pw" });
    expect(result.ok).toBe(false);
    const line = testLine("Storage", result);
    expect(line).toContain("this account cannot read storage health");
    expect(line).toContain("SNMPv3");
  });

  test("a dsm account that can read storage is an admin: ok with the over_privileged warning", async () => {
    const result = await getDefinition("storage")!.test({ address: ADDRESS, token: "boss:pw" });
    expect(result).toMatchObject({ ok: true, role: "admin", problem: "over_privileged", account: "boss" });
    expect(result.overPrivileged).toMatch(/admin/i);
    expect(result.features).toContain("volumes");
  });

  test("snmpv3 settings identify by serial and test without any dsm login", async () => {
    const token = "snmpv3:reader:authpass:privpass";
    const def = getDefinition("storage")!;
    expect(await def.identify({ address: "http://nas2.test:161", token })).toMatchObject({ uniqueId: "SN-SNMP-9", label: "nas-two" });
    const result = await def.test({ address: "http://nas2.test:161", token });
    expect(result).toMatchObject({ ok: true, role: "reader", account: "reader" });
    expect(result.overPrivileged).toBeUndefined();
    expect(snmpConfigs[0]).toMatchObject({ host: "nas2.test", user: "reader", authPassword: "authpass", privPassword: "privpass" });
  });

  test("the tool is offered once an instance is set up, and reads through the production adapter", async () => {
    expect(storageAdapterConfigured()).toBe(false);
    const made = await confirmSetup({ type: "storage", address: ADDRESS, token: "boss:pw" });
    expect(made.ok).toBe(true);
    expect(getHouseholdSettingValue("household.storage.url")).toBe(ADDRESS);
    expect(storageAdapterConfigured()).toBe(true);
    const run = await runStorageTool({ actor: { id: "p1", role: "adult" }, band: "adult", args: { action: "volumes" }, callId: "c1", run: {}, context: [], approved: false } as never);
    expect(run.outcome.result?.reply?.text ?? "").toContain("75%");
  });

  test("a snmp instance reads through the production adapter too", async () => {
    const made = await confirmSetup({ type: "storage", address: "http://nas2.test:161", token: "snmpv3:reader:authpass:privpass" });
    expect(made.ok).toBe(true);
    const run = await runStorageTool({ actor: { id: "p1", role: "adult" }, band: "adult", args: { action: "system" }, callId: "c2", run: {}, context: [], approved: false } as never);
    expect(run.outcome.result?.reply?.text ?? "").toMatch(/up 1h/);
  });
});
