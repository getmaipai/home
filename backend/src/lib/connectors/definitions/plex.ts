// INTEG-P4: Plex is found by GDM on the LAN and signed in with a plex.tv PIN (see connectors/plexPin.ts). The announce carries the
// server's own machine id, so a hub that moves keeps its card instead of becoming a second one. Every call below is plain HTTP to
// the address the household confirmed; the token rides in a header and never in a returned value or a log line.
import type { Announce, Connection, ConnectorDefinition, GdmReply, Identity, TestResult } from "@/lib/connectors/definitions/types";

const CALL_TIMEOUT_MS = 10_000;
const DEFAULT_PORT = "32400";

const textOf = (value: unknown): string => (typeof value === "string" ? value.trim() : "");
const recordOf = (value: unknown): Record<string, unknown> => (typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {});

/** One JSON GET against the confirmed address. A refusal, a timeout or a bad body is null, never a throw. */
async function getJson(conn: Connection, path: string): Promise<Record<string, unknown> | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), CALL_TIMEOUT_MS);
  try {
    const response = await (conn.fetch ?? globalThis.fetch)(`${conn.address.replace(/\/$/, "")}${path}`, {
      headers: conn.token.trim() === "" ? { accept: "application/json" } : { accept: "application/json", "X-Plex-Token": conn.token.trim() },
      signal: controller.signal,
    });
    if (!response.ok) return null;
    try { return recordOf(await response.json()); } catch { return null; }
  } catch { return null; } finally { clearTimeout(timer); }
}

/** Reads the GDM reply into an announce. No `Resource-Identifier` means nothing to dedupe on, so the server is skipped. */
function parseGdm(reply: GdmReply): Announce | null {
  const uniqueId = textOf(reply.fields["Resource-Identifier"]);
  if (uniqueId === "") return null;
  const port = textOf(reply.fields.Port) || DEFAULT_PORT;
  return { uniqueId, label: textOf(reply.fields.Name), address: `http://${reply.address}:${port}`, version: textOf(reply.fields.Version) };
}

/** The signed-in plex.tv account, or null when the server will not say. `/myplex/account` first, then the shared list. */
async function signedInAccount(conn: Connection): Promise<{ id: string; name: string } | null> {
  const mine = recordOf(recordOf(await getJson(conn, "/myplex/account")).account);
  const id = textOf(mine.id);
  if (id !== "") return { id, name: textOf(mine.friendlyName) || textOf(mine.title) };
  const container = recordOf((await getJson(conn, "/accounts"))?.MediaContainer);
  const first = recordOf(Array.isArray(container) ? container[0] : container.Account ?? container.account);
  return textOf(first.id) === "" ? null : { id: textOf(first.id), name: textOf(first.title) || textOf(first.friendlyName) };
}

export const plexDefinition: ConnectorDefinition = {
  type: "plex",
  name: "Plex",
  auth: "plex_pin",
  discovery: [{ kind: "gdm", parse: parseGdm }],
  setup: [
    { id: "address", kind: "address", title: "Where your Plex server runs on your home network." },
    { id: "token", kind: "token", title: "Your Plex token, from signing in with a Plex PIN." },
  ],
  capabilities: { read: ["library", "sessions"], control: [], answer: ["media"] },
  credentialKey: "household.plex.owner_token",
  addressKey: "household.plex.url",
  async identify(conn) {
    const identity = recordOf(recordOf(await getJson(conn, "/identity")).MediaContainer);
    const uniqueId = textOf(identity.machineIdentifier);
    if (uniqueId === "") return { problem: "unreachable" };
    return identityFrom(uniqueId, textOf(identity.version), textOf(identity.friendlyName));
  },
  async test(conn): Promise<TestResult> {
    const identity = recordOf(recordOf(await getJson(conn, "/identity")).MediaContainer);
    if (textOf(identity.machineIdentifier) === "") return { ok: false, role: "user", features: [], problem: "unreachable" };
    const account = await signedInAccount(conn);
    // The house-wide token is the owner's own: it sees every screen in the house, so only it earns now_playing.
    const owner = account !== null && textOf(recordOf(recordOf(await getJson(conn, "/accounts")).owner).id) === account.id;
    return {
      ok: true,
      role: owner ? "owner" : "user",
      features: owner ? ["recently_added", "search", "now_playing"] : ["recently_added", "search"],
      account: account?.name,
      version: textOf(identity.version),
    };
  },
};

const identityFrom = (uniqueId: string, version: string, friendlyName: string): Identity => ({ uniqueId, version, label: friendlyName });