// INTEG-P2a: Frigate is the household's camera server. Its definition carries the two calls that say who signed in and what the
// server can do, plus the identity check the setup framework runs before an instance exists.
import { normalizePin, pemForPin, pinnedTls, probeCertificate } from "@/lib/net/pinnedTls";
import type { Connection, ConnectorDefinition, Identity, Problem, TestResult } from "@/lib/connectors/definitions/types";

const OVER_PRIVILEGED = "This Frigate account is an admin. Make a user with the viewer role; MaiPai only needs to watch.";
const PORT_WARNING = "Port 5000 has no sign-in and can change everything. Use the address on port 8971 with a viewer login.";

/** The base address without a trailing slash, so paths join cleanly. */
const baseOf = (address: string): string => address.replace(/\/+$/, "");

/** INTEG-P9: an https address is trusted only by a stored fingerprint. Plain http needs none. */
async function pinCheck(conn: Connection): Promise<{ ok: true } | { ok: false; fingerprint?: string; problem: Problem }> {
  if (!conn.address.startsWith("https:")) return { ok: true };
  const fp = await (conn.peerFingerprint ?? (async (address) => (await probeCertificate(address))?.fingerprint256 ?? null))(baseOf(conn.address));
  if (fp === null) return { ok: false, problem: "unreachable" };
  if (conn.pin === undefined || conn.pin === "" || normalizePin(conn.pin) !== normalizePin(fp)) return { ok: false, problem: "tls_unpinned", fingerprint: fp };
  return { ok: true };
}

/** GET a path as text through the connection's fetch (or global fetch when none is given). Throws nothing. */
async function getText(conn: Connection, path: string): Promise<{ ok: boolean; status: number; body: string }> {
  try {
    const init: Record<string, unknown> = conn.token === "" ? {} : { headers: { Authorization: `Bearer ${conn.token}` } };
    // INTEG-P9: on the real network the pin is checked inside this very connection (verification stays on); no pin or no certificate means no request.
    if (conn.address.startsWith("https:") && conn.fetch === undefined) {
      const pin = conn.pin ?? "";
      const pem = pin === "" ? null : await pemForPin(baseOf(conn.address), pin);
      if (pem === null) return { ok: false, status: 0, body: "" };
      init.tls = pinnedTls(pin, pem);
    }
    const response = await (conn.fetch ?? fetch)(`${baseOf(conn.address)}${path}`, init as RequestInit);
    return { ok: response.ok, status: response.status, body: (await response.text()).trim() };
  } catch { return { ok: false, status: 0, body: "" }; }
}

/** GET a path as JSON through the connection's fetch (or global fetch when none is given). Throws nothing. */
async function getJson(conn: Connection, path: string): Promise<{ ok: boolean; status: number; body: Record<string, unknown> }> {
  const result = await getText(conn, path);
  if (!result.ok) return { ok: false, status: result.status, body: {} };
  try { return { ok: true, status: result.status, body: JSON.parse(result.body) as Record<string, unknown> }; } catch { return { ok: false, status: result.status, body: {} }; }
}

const versionOf = async (conn: Connection): Promise<string | null> => {
  const result = await getText(conn, "/api/version");
  return result.ok ? result.body : null;
};

const featuresOf = (config: Record<string, unknown>): string[] => {
  const enabled = (section: string): boolean => {
    const value = config[section];
    return typeof value === "object" && value !== null && (value as Record<string, unknown>).enabled === true;
  };
  const features: string[] = [];
  if (enabled("semantic_search")) features.push("search");
  if (enabled("face_recognition")) features.push("faces");
  if (enabled("lpr")) features.push("plates");
  if (enabled("genai")) features.push("summary");
  return features;
};

export const frigateDefinition: ConnectorDefinition = {
  type: "frigate",
  name: "Frigate",
  auth: "login",
  discovery: [{ kind: "none" }],
  setup: [
    { id: "address", kind: "address", title: "Where your Frigate camera server runs on your home network." },
    { id: "login", kind: "login", title: "A Frigate user with the viewer role, written as name:password." },
  ],
  capabilities: { read: ["events", "review", "search"], control: [], answer: ["camera_events"] },
  credentialKey: "household.frigate.login",
  addressKey: "household.frigate.url",
  async identify(conn): Promise<Identity | { problem: Problem; fingerprint?: string }> {
    const pinned = await pinCheck(conn);
    if (!pinned.ok) return { problem: pinned.problem, ...(pinned.fingerprint === undefined ? {} : { fingerprint: pinned.fingerprint }) };
    const version = await versionOf(conn);
    if (version === null) return { problem: "unreachable" };
    return { uniqueId: baseOf(conn.address).toLowerCase(), version, label: "Frigate" };
  },
  async test(conn): Promise<TestResult> {
    const pinned = await pinCheck(conn);
    if (!pinned.ok) return { ok: false, role: "", features: [], problem: pinned.problem, ...(pinned.fingerprint === undefined ? {} : { fingerprint: pinned.fingerprint }) };
    const version = await versionOf(conn);
    if (version === null) return { ok: false, role: "", features: [], problem: "unreachable" };
    const profile = await getJson(conn, "/api/profile");
    if (!profile.ok || profile.status === 401 || profile.status === 403) return { ok: false, role: "", features: [], problem: "bad_login" };
    const username = typeof profile.body.username === "string" ? profile.body.username : "";
    const role = typeof profile.body.role === "string" ? profile.body.role : "";
    const config = await getJson(conn, "/api/config");
    const features = config.ok ? featuresOf(config.body) : [];
    const warnings: string[] = [];
    if (role === "admin") warnings.push(OVER_PRIVILEGED);
    try { if (new URL(baseOf(conn.address)).port === "5000") warnings.push(PORT_WARNING); } catch { /* not a parseable address, skip the port warning */ }
    return {
      ok: true,
      role,
      ...(warnings.length > 0 ? { overPrivileged: warnings.join(" ") } : {}),
      features,
      problem: warnings.length > 0 ? "over_privileged" as const : undefined,
      account: username,
      version,
    };
  },
};