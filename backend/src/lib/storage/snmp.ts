// INTEG-P5 (design section 3.3): the generic storage adapter over plain SNMP, for any box that speaks the host resources
// MIB (1.3.6.1.2.1.25.2.3). Volumes come from hrStorageTable: description (.3), allocation units (.4), size (.5) and
// used (.6), joined by the last number of each OID; only rows whose description starts with "/" count as mounted
// volumes. Bytes are units * count. createNetSnmpClient is the real SNMPv3 transport (net-snmp, MIT); any client with
// walk(oid) works.
import type { Disk, StorageAdapter, StorageAlert, StorageSystem, Volume } from "./adapter";

export type SnmpClient = { walk(oid: string): Promise<{ oid: string; value: string | number }[]> };

const HR_DESCR = "1.3.6.1.2.1.25.2.3.1.3";
const HR_UNITS = "1.3.6.1.2.1.25.2.3.1.4";
const HR_SIZE = "1.3.6.1.2.1.25.2.3.1.5";
const HR_USED = "1.3.6.1.2.1.25.2.3.1.6";

/** The trailing index of an OID under a walked table column, or "" when the OID does not sit under it. */
const rowIndex = (oid: string, column: string): string => (oid.startsWith(`${column}.`) ? oid.slice(column.length + 1) : "");

const num = (value: unknown): number => {
  const parsed = typeof value === "string" ? Number(value) : typeof value === "number" ? value : NaN;
  return Number.isFinite(parsed) ? parsed : 0;
};

export function createSnmpAdapter(deps: { client: SnmpClient }): StorageAdapter {
  const walk = async (column: string): Promise<Map<string, string | number>> => {
    const rows = await deps.client.walk(column);
    const map = new Map<string, string | number>();
    for (const row of rows) {
      const index = rowIndex(row.oid, column);
      if (index !== "") map.set(index, row.value);
    }
    return map;
  };

  return {
    async volumes(): Promise<Volume[] | { problem: string }> {
      const [descr, units, size, used] = await Promise.all([walk(HR_DESCR), walk(HR_UNITS), walk(HR_SIZE), walk(HR_USED)]);
      const volumes: Volume[] = [];
      for (const [index, rawDescr] of descr) {
        const name = String(rawDescr ?? "").trim();
        if (!name.startsWith("/")) continue; // memory and swap rows do not start with a slash
        const unitBytes = num(units.get(index));
        const totalBytes = unitBytes * num(size.get(index));
        const usedBytes = unitBytes * num(used.get(index));
        volumes.push({ name, totalBytes, usedBytes, freeBytes: Math.max(0, totalBytes - usedBytes), percent: totalBytes > 0 ? Math.round((usedBytes / totalBytes) * 100) : 0, status: "normal" });
      }
      return volumes;
    },
    // The generic disk path (hrDeviceStorage at 1.3.6.1.2.1.25.3.2) needs a second table join per box family and is not
    // cheap enough to be worth it here; disks stay empty on the generic path.
    async disks(): Promise<Disk[] | { problem: string }> {
      return [];
    },
    async system(): Promise<StorageSystem | { problem: string }> {
      // sysUpTime.0 (1.3.6.1.2.1.1.3.0) is ticks of 10 ms; sysObjectID.0 names the box family.
      const [uptimeRows, objectRows] = await Promise.all([deps.client.walk("1.3.6.1.2.1.1.3"), deps.client.walk("1.3.6.1.2.1.1.2")]);
      const uptimeTick = num(uptimeRows.find((row) => row.oid.endsWith(".0"))?.value);
      return { model: String(objectRows[0]?.value ?? "unknown"), version: "snmp", uptimeSeconds: Math.round(uptimeTick / 100) };
    },
    async alerts(): Promise<StorageAlert[] | { problem: string }> {
      return [];
    },
  };
}

/** A real SNMPv3 client on net-snmp (MIT): authPriv with SHA and AES, a 5 second timeout, subtree walks only (read-only). */
export function createNetSnmpClient(options: { host: string; port: string; user: string; authPassword: string; privPassword: string }): SnmpClient {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const snmp = require("net-snmp");
  return {
    walk: (oid: string) => new Promise((resolve, reject) => {
      const session = snmp.createV3Session(options.host, { name: options.user, level: snmp.SecurityLevel.authPriv, authProtocol: snmp.AuthProtocols.sha, authKey: options.authPassword, privProtocol: snmp.PrivProtocols.aes, privKey: options.privPassword }, { port: Number(options.port), timeout: 5000, retries: 1 });
      const rows: { oid: string; value: string | number }[] = [];
      const feed = (varbinds: Array<{ oid: string; value: unknown; type: number }>) => {
        for (const item of varbinds) if (!snmp.isVarbindError(item)) rows.push({ oid: item.oid, value: Buffer.isBuffer(item.value) ? item.value.toString() : typeof item.value === "number" ? item.value : String(item.value) });
      };
      session.subtree(oid, feed, (error: Error | null) => { session.close(); if (error) reject(error); else resolve(rows); });
    }),
  };
}
