// INTEG-P1: Home Assistant is the household's own hub, so its definition carries both the network announce and the two calls that say who
// signed in. The websocket client below is the default; tests inject a fake through `__setHaApiForTests`.
import { problemCopy } from "@/lib/connectors/definitions/copy";
import type { Announce, Connection, ConnectorDefinition, Identity, Problem, TestResult, ZeroconfService } from "@/lib/connectors/definitions/types";

export type HaApi = {
  config(conn: Connection): Promise<{ ok: true; uuid: string; version: string; location_name: string } | { ok: false; problem: Problem }>;
  currentUser(conn: Connection): Promise<({ ok: true } & { name: string; is_admin: boolean; is_owner: boolean }) | { ok: false; problem: Problem }>;
};

const CALL_TIMEOUT_MS = 5_000;
const OVER_PRIVILEGED = "This Home Assistant account is an admin. Home only needs a regular user to read and control devices; make one and use its token.";
/** A release older than this year cannot carry what Home reads from it. */
const MIN_YEAR = 2023;

type SocketLike = Pick<WebSocket, "readyState" | "send" | "close" | "addEventListener">;

let api: HaApi | null = null;
/** Test-only: swap the websocket client for a fake, or pass null to go back to the real one. */
export function __setHaApiForTests(next: HaApi | null): void { api = next; }

const wsUrl = (address: string): string => {
  const url = new URL(address);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  url.pathname = "/api/websocket";
  url.search = "";
  url.hash = "";
  return url.toString();
};

const jsonOf = async (message: MessageEvent): Promise<Record<string, unknown>> => {
  try { return JSON.parse(String(message.data)) as Record<string, unknown>; } catch { return {}; }
};

/** One websocket round trip: authenticate with the long-lived token, then collect the answers to `calls`, matched by message id. */
async function call(address: string, token: string, calls: Array<{ id: number; type: string }>, socket: (url: string) => SocketLike = (url) => new WebSocket(url)): Promise<Record<number, Record<string, unknown>>> {
  const opened = socket(wsUrl(address));
  const answers = new Map<number, Record<string, unknown>>();
  try {
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("timeout")), CALL_TIMEOUT_MS);
      const finish = (): void => { clearTimeout(timer); resolve(); };
      const fail = (): void => { clearTimeout(timer); reject(new Error("closed")); };
      let sentAuth = false;
      opened.addEventListener("message", (event: MessageEvent) => {
        void (async () => {
          const message = await jsonOf(event);
          const type = typeof message.type === "string" ? message.type : "";
          if (type === "auth_required") {
            sentAuth = true;
            opened.send(JSON.stringify({ type: "auth", access_token: token }));
            return;
          }
          if (type === "auth_invalid") { fail(); return; }
          if (type === "auth_ok") for (const wanted of calls) opened.send(JSON.stringify({ id: wanted.id, type: wanted.type }));
          const id = typeof message.id === "number" ? message.id : -1;
          if (id >= 0 && !answers.has(id)) answers.set(id, message);
          if (calls.every((wanted) => answers.has(wanted.id))) finish();
        })();
      });
      opened.addEventListener("error", fail);
      opened.addEventListener("close", () => { if (!sentAuth) fail(); else finish(); });
    });
  } finally { opened.close(); }
  return Object.fromEntries(answers);
}

const textOf = (value: unknown): string => (typeof value === "string" ? value.trim() : "");

const liveApi: HaApi = {
  async config(conn) {
    let answers: Record<number, Record<string, unknown>>;
    try { answers = await call(conn.address, conn.token, [{ id: 1, type: "get_config" }]); } catch { return { ok: false, problem: "unreachable" }; }
    const result = answers[1]?.result;
    const config = typeof result === "object" && result !== null ? (result as Record<string, unknown>) : {};
    const uuid = textOf(config.uuid);
    if (uuid === "") return { ok: false, problem: "unreachable" };
    return { ok: true, uuid, version: textOf(config.version), location_name: textOf(config.location_name) };
  },
  async currentUser(conn) {
    let answers: Record<number, Record<string, unknown>>;
    try { answers = await call(conn.address, conn.token, [{ id: 2, type: "auth/current_user" }]); } catch { return { ok: false, problem: "bad_login" }; }
    const result = answers[2]?.result;
    const user = typeof result === "object" && result !== null ? (result as Record<string, unknown>) : {};
    return { ok: true, name: textOf(user.name), is_admin: user.is_admin === true, is_owner: user.is_owner === true };
  },
};

const ha = (): HaApi => api ?? liveApi;

/** Reads the mDNS TXT record into an announce. No `uuid` means nothing to dedupe on, so the service is skipped. */
function parseZeroconf(service: ZeroconfService): Announce | null {
  const uniqueId = textOf(service.txt.uuid);
  if (uniqueId === "") return null;
  return { uniqueId, label: textOf(service.txt.location_name) || service.name, address: textOf(service.txt.internal_url).replace(/\/$/, "") || `http://${reachableHost(service)}:${service.port}`, version: textOf(service.txt.version) };
}

/** The first dotted number is the release year, which is all the age check needs. */
const tooOld = (version: string): boolean => {
  const year = Number(version.split(".")[0]);
  return Number.isFinite(year) && year > 0 && year < MIN_YEAR;
};

const identityFrom = (config: { uuid: string; version: string; location_name: string }): Identity => ({ uniqueId: config.uuid, version: config.version, label: config.location_name });

export const homeAssistantDefinition: ConnectorDefinition = {
  type: "home_assistant",
  name: "Home Assistant",
  auth: "token",
  discovery: [{ kind: "zeroconf", serviceType: "home-assistant", parse: parseZeroconf }],
  setup: [
    { id: "address", kind: "address", title: "Where your Home Assistant runs on your home network." },
    { id: "token", kind: "token", title: "A long-lived access token from its profile page." },
  ],
  options: [{ id: "location_name", kind: "choose", title: "The name this instance shows in Home." }],
  capabilities: { read: ["states", "history"], control: ["services"], answer: ["house"] },
  credentialKey: "home.access_token",
  addressKey: "home.base_url",
  async identify(conn) {
    const config = await ha().config(conn);
    if (!config.ok) return { problem: config.problem };
    return identityFrom(config);
  },
  async test(conn): Promise<TestResult> {
    const config = await ha().config(conn);
    if (!config.ok) return { ok: false, role: "user", features: [], problem: config.problem };
    const user = await ha().currentUser(conn);
    if (!user.ok) return { ok: false, role: "user", features: [], problem: user.problem };
    const role = user.is_owner ? "owner" : user.is_admin ? "admin" : "user";
    const overPrivileged = user.is_owner || user.is_admin ? OVER_PRIVILEGED : undefined;
    const old = tooOld(config.version);
    return {
      ok: !old,
      role,
      ...(overPrivileged ? { overPrivileged } : {}),
      features: ["states", "services"],
      problem: old ? "too_old" as const : overPrivileged ? "over_privileged" as const : undefined,
      account: user.name,
      version: config.version,
    };
  },
};

/** INTEG: the address a person can open. HA's own internal_url wins; else an IPv4 address, else a routable IPv6 one, else the mDNS
 * name. A link-local IPv6 address (fe80::) carries no zone in a URL and never connects, so it is never offered. */
export function reachableHost(service: { host: string; addresses: string[] }): string {
  const v4 = service.addresses.find((item) => /^\d{1,3}(\.\d{1,3}){3}$/.test(item));
  if (v4) return v4;
  const v6 = service.addresses.find((item) => item.includes(":") && !/^fe80:/i.test(item));
  if (v6) return `[${v6}]`;
  return service.host.replace(/\.$/, "");
}
