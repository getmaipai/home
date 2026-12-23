// INTEG-P5 (design section 3.3, section 8 F6): the generic storage tool with a DSM adapter and an SNMP adapter, on fakes.
import { afterEach, describe, expect, test } from "bun:test";
import { createDsmAdapter, dsmLogin } from "@/lib/storage/dsm";
import { createSnmpAdapter } from "@/lib/storage/snmp";
import { __setStorageDepsForTests, runStorageTool, storageTool, storageToolSpec } from "@/lib/household/storage";

const TB = 1_000_000_000_000;
let seen: Array<{ get(name: string): string | null }> = [];
const dsmFake = (opts: { needOtp?: boolean } = {}) => (async (input: string | URL | Request) => {
  const url = new URL(String(input));
  const q = url.searchParams; seen.push(q as unknown as URLSearchParams);
  const api = q.get("api");
  if (api === "SYNO.API.Auth") {
    if (opts.needOtp && !q.get("device_id") && q.get("otp_code") !== "123456") return Response.json({ success: false, error: { code: 403 } });
    return Response.json({ success: true, data: { sid: "sid-1", ...(q.get("enable_device_token") === "yes" ? { did: "dev-token-1" } : {}) } });
  }
  if (api === "SYNO.Storage.CGI.Storage") return Response.json({ success: true, data: { volumes: [{ id: "volume_1", status: "normal", size: { total: String(8 * TB), used: String(6 * TB) } }] } });
  return Response.json({ success: false, error: { code: 102 } });
}) as unknown as typeof fetch;

afterEach(() => { __setStorageDepsForTests(null); seen = []; });

describe("storage (P5)", () => {
  test("dsm volumes percent and free", async () => {
    const adapter = createDsmAdapter({ address: "http://nas.test:5000", account: "reader", password: "pw", fetch: dsmFake() });
    const volumes = await adapter.volumes();
    expect(volumes).toEqual([{ name: "volume_1", totalBytes: 8 * TB, usedBytes: 6 * TB, freeBytes: 2 * TB, percent: 75, status: "normal" }]);
  });

  test("2fa code once then device token", async () => {
    const fake = dsmFake({ needOtp: true });
    const first = await dsmLogin({ address: "http://nas.test:5000", account: "reader", password: "pw", fetch: fake });
    expect(first).toMatchObject({ ok: false, problem: "needs_2fa" });
    const second = await dsmLogin({ address: "http://nas.test:5000", account: "reader", password: "pw", otp: "123456", fetch: fake });
    expect(second).toMatchObject({ ok: true, deviceToken: "dev-token-1" });
    expect(seen.some((q) => q.get("enable_device_token") === "yes" && q.get("otp_code") === "123456")).toBe(true);
    seen = [];
    const third = await dsmLogin({ address: "http://nas.test:5000", account: "reader", password: "pw", deviceToken: "dev-token-1", fetch: fake });
    expect(third.ok).toBe(true);
    expect(seen.every((q) => q.get("otp_code") === null)).toBe(true);
    expect(seen.some((q) => q.get("device_id") === "dev-token-1")).toBe(true);
  });

  test("snmp volumes from oids", async () => {
    const table: Record<string, Array<{ oid: string; value: string | number }>> = {
      "1.3.6.1.2.1.25.2.3.1.3": [{ oid: "1.3.6.1.2.1.25.2.3.1.3.41", value: "/volume1" }, { oid: "1.3.6.1.2.1.25.2.3.1.3.42", value: "Physical memory" }],
      "1.3.6.1.2.1.25.2.3.1.4": [{ oid: "1.3.6.1.2.1.25.2.3.1.4.41", value: 4096 }, { oid: "1.3.6.1.2.1.25.2.3.1.4.42", value: 1024 }],
      "1.3.6.1.2.1.25.2.3.1.5": [{ oid: "1.3.6.1.2.1.25.2.3.1.5.41", value: (8 * TB) / 4096 }, { oid: "1.3.6.1.2.1.25.2.3.1.5.42", value: 1000 }],
      "1.3.6.1.2.1.25.2.3.1.6": [{ oid: "1.3.6.1.2.1.25.2.3.1.6.41", value: (6 * TB) / 4096 }, { oid: "1.3.6.1.2.1.25.2.3.1.6.42", value: 500 }],
    };
    const adapter = createSnmpAdapter({ client: { walk: async (oid: string) => table[oid] ?? [] } });
    expect(await adapter.volumes()).toEqual([{ name: "/volume1", totalBytes: 8 * TB, usedBytes: 6 * TB, freeBytes: 2 * TB, percent: 75, status: "normal" }]);
  });

  test("no synology in tool copy", async () => {
    const spec = storageToolSpec();
    expect(storageTool.id).toBe("storage");
    expect([...storageTool.actions]).toEqual(["volumes", "disks", "system", "alerts"]);
    expect(storageTool.readActions).toEqual(storageTool.actions);
    expect(JSON.stringify(spec)).not.toMatch(/synology|dsm|diskstation|snmp/i);
    const fake = { volumes: async () => [{ name: "volume_1", totalBytes: 8 * TB, usedBytes: 6 * TB, freeBytes: 2 * TB, percent: 75, status: "normal" }], disks: async () => [], system: async () => ({ model: "NAS", version: "1", uptimeSeconds: 1 }), alerts: async () => [] };
    __setStorageDepsForTests({ adapter: async () => fake, audit: () => {} } as never);
    const result = await runStorageTool({ actor: { id: "p1", role: "adult" }, band: "adult", args: { action: "volumes" }, callId: "c1", run: {}, context: [], approved: false });
    const answer = result.outcome.result?.reply?.text ?? "";
    expect(answer).toContain("75%");
    expect(answer).toMatch(/2(\.0)? TB free/);
    expect(answer).not.toMatch(/synology|dsm/i);
  });
});
