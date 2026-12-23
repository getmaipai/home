// INTEG-P8 (design section 3.3, section 8 F6): the `storage` connector type. One household storage box, reached either over a
// Synology DSM webapi login or over plain SNMPv3 with a read-only user. Identity is the box's own serial (or its sysName on
// the SNMP path), never the address. No secrets ride in any returned value.
import { STORAGE_LOGIN_KEY, STORAGE_URL_KEY } from "@/settings/householdServiceKeys";
import type { ConnectorDefinition, Connection, Identity, Problem, TestResult } from "@/lib/connectors/definitions/types";
import { dsmLogin } from "@/lib/storage/dsm";
import { createNetSnmpClient, type SnmpClient } from "@/lib/storage/snmp";

/** What the SNMP path needs to reach one box. The port stays text because the walk takes it as given. */
export type SnmpConfig = { host: string; port: string; user: string; authPassword: string; privPassword: string };
/** What this type's own network calls need. Production fills these in; tests pass fakes through the hook below. */
export type StorageNetwork = { fetch?: typeof fetch; snmp?: (config: SnmpConfig) => SnmpClient };

let network: StorageNetwork | null = null;
/** Test-only: swap the fetch and the SNMP client builder for fakes, or pass null to go back to the real ones. */
export function __setStorageNetworkForTests(next: StorageNetwork | null): void { network = next; }
export const storageNetwork = (): StorageNetwork => network ?? {};

/** A DSM account as `name:password`, or an SNMPv3 read-only user as `snmpv3:user:authpassword:privpassword`. Null when malformed. */
export function parseStorageLogin(token: string): { kind: "dsm"; account: string; password: string } | { kind: "snmp"; user: string; authPassword: string; privPassword: string } | null {
  const text = token.trim();
  if (text.startsWith("snmpv3:")) {
    // INTEG-P8: four parts on the colon, the scheme then the three SNMPv3 credentials. The last part keeps any extra colons.
    const first = text.indexOf(":");
    const rest = text.slice(first + 1);
    const second = rest.indexOf(":");
    if (second < 0) return null;
    const third = rest.indexOf(":", second + 1);
    if (third < 0) return null;
    const user = rest.slice(0, second).trim();
    const authPassword = rest.slice(second + 1, third).trim();
    const privPassword = rest.slice(third + 1).trim();
    if (user === "" || authPassword === "" || privPassword === "") return null;
    return { kind: "snmp", user, authPassword, privPassword };
  }
  const split = text.indexOf(":");
  if (split < 0) return null;
  const account = text.slice(0, split).trim();
  const password = text.slice(split + 1).trim();
  if (account === "" || password === "") return null;
  return { kind: "dsm", account, password };
}

/** The SNMP client for one address: the test hook's builder when there is one, else the net-snmp stub (which throws until net-snmp is added). */
export function snmpClientFor(address: string, login: NonNullable<ReturnType<typeof parseStorageLogin>>): SnmpClient {
  let url: URL;
  try { url = new URL(address); } catch { url = new URL(`http://${address}`); }
  const config: SnmpConfig = {
    host: url.hostname,
    port: url.port !== "" ? url.port : "161",
    user: login.kind === "snmp" ? login.user : login.account,
    authPassword: login.kind === "snmp" ? login.authPassword : login.password,
    privPassword: login.kind === "snmp" ? login.privPassword : login.password,
  };
  return storageNetwork().snmp?.(config) ?? createNetSnmpClient(config);
}

const textOf = (value: unknown): string => (typeof value === "string" ? value.trim() : "");
const KNOWN_PROBLEMS: readonly Problem[] = ["unreachable", "bad_login", "needs_2fa"];
/** A DSM login failure names itself; anything else reads as unreachable. */
const asProblem = (problem: string): Problem => (KNOWN_PROBLEMS.includes(problem as Problem) ? (problem as Problem) : "unreachable");

const entryUrl = (address: string, query: string): string => `${address.replace(/\/+$/, "")}/webapi/entry.cgi?${query}`;

type EntryJson = { success?: boolean; data?: Record<string, unknown>; error?: { code?: number } };

async function entryGet(address: string, query: string, fetchImpl: typeof fetch): Promise<EntryJson | null> {
  let response: Response;
  try { response = await fetchImpl(entryUrl(address, query)); } catch { return null; }
  if (!response.ok) return null;
  try { return JSON.parse(await response.text()) as EntryJson; } catch { return null; }
}

const FEATURES = ["volumes", "disks", "system", "alerts"] as const;
const OVER_PRIVILEGED = "This storage account is an administrator. Home only needs to read storage health; use a read-only SNMPv3 user if you can.";

/** Who the box behind this address is, over a DSM login: the serial is the identity, the model is the label. */
async function identifyDsm(conn: Connection, login: { kind: "dsm"; account: string; password: string }): Promise<Identity | { problem: Problem }> {
  const session = await dsmLogin({ address: conn.address, account: login.account, password: login.password, fetch: storageNetwork().fetch });
  if (!session.ok) return { problem: asProblem(session.problem) };
  const body = await entryGet(conn.address, `api=SYNO.DSM.Info&version=1&method=getinfo&format=sid&_sid=${encodeURIComponent(session.sid)}`, storageNetwork().fetch ?? fetch);
  const data = (body?.data ?? {}) as Record<string, unknown>;
  const serial = textOf(data.serial);
  if (serial === "") return { problem: "unreachable" };
  const version = textOf(data.version_string);
  return { uniqueId: serial, version, label: textOf(data.model) || serial };
}

/** Who the box behind this address is, over SNMP: the Synology serial OID, falling back to sysName. */
async function identifySnmp(conn: Connection, login: { kind: "snmp"; user: string; authPassword: string; privPassword: string }): Promise<Identity | { problem: Problem }> {
  try {
    const client = snmpClientFor(conn.address, login);
    const [serialRows, nameRows] = await Promise.all([client.walk("1.3.6.1.4.1.6574.1.5.2"), client.walk("1.3.6.1.2.1.1.5")]);
    const serial = textOf(serialRows[0]?.value);
    const sysName = textOf(nameRows[0]?.value);
    const uniqueId = serial || sysName;
    if (uniqueId === "") return { problem: "unreachable" };
    return { uniqueId, version: "snmp", label: sysName || serial };
  } catch { return { problem: "unreachable" }; }
}

export const storageDefinition: ConnectorDefinition = {
  type: "storage",
  name: "Storage",
  auth: "dsm_login",
  discovery: [{ kind: "none" }],
  setup: [
    { id: "address", kind: "address", title: "Where your storage box runs on your home network." },
    { id: "login", kind: "login", title: "A DSM account as name:password, or an SNMPv3 read-only user as snmpv3:user:authpassword:privpassword." },
  ],
  capabilities: { read: [...FEATURES], control: [], answer: ["house"] },
  credentialKey: STORAGE_LOGIN_KEY,
  addressKey: STORAGE_URL_KEY,
  async identify(conn): Promise<Identity | { problem: Problem }> {
    const login = parseStorageLogin(conn.token);
    if (login === null) return { problem: "bad_login" };
    return login.kind === "dsm" ? identifyDsm(conn, login) : identifySnmp(conn, login);
  },
  async test(conn): Promise<TestResult> {
    const login = parseStorageLogin(conn.token);
    if (login === null) return { ok: false, role: "reader", features: [], problem: "bad_login" };
    if (login.kind === "snmp") {
      const identity = await identifySnmp(conn, login);
      if ("problem" in identity) return { ok: false, role: "reader", features: [], problem: identity.problem };
      return { ok: true, role: "reader", features: [...FEATURES], account: login.user, version: identity.version };
    }
    const identity = await identifyDsm(conn, login);
    if ("problem" in identity) return { ok: false, role: "reader", features: [], problem: identity.problem };
    const session = await dsmLogin({ address: conn.address, account: login.account, password: login.password, fetch: storageNetwork().fetch });
    if (!session.ok) return { ok: false, role: "reader", features: [], problem: asProblem(session.problem), account: login.account };
    const body = await entryGet(conn.address, `api=SYNO.Storage.CGI.Storage&version=1&method=load_info&format=sid&_sid=${encodeURIComponent(session.sid)}`, storageNetwork().fetch ?? fetch);
    // INTEG-P8 (F6): a non-admin account is refused the storage API with 105, a different thing from a bad login.
    if (body?.error?.code === 105) return { ok: false, role: "reader", features: [], problem: "no_access", account: login.account };
    return { ok: true, role: "admin", features: [...FEATURES], problem: "over_privileged", overPrivileged: OVER_PRIVILEGED, account: login.account, version: identity.version };
  },
};