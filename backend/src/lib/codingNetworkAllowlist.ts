// CODE-03: the sites the coding helper may reach. One household list (`coding.network_allowlist`, default empty = no network at all), exact host names only.
// Home validates and records it and sends it to the Stack as `network_allowlist`; the sandbox and its network lock are the Stack's. Home never claims the list
// is enforced unless the Stack's runtime report says it serves the hosts policy. A child or a teen never gets the list, whatever it says.
import { db } from "@/db";
import { people } from "@/db/schema";
import { isOutsideAgentAudience } from "@/lib/audience";
import { getHouseholdSettingValue } from "@/lib/settings";
import { and, eq, isNull } from "drizzle-orm";
import type { RuntimeReading } from "@/lib/codeReady";

export const NETWORK_ALLOWLIST_KEY = "coding.network_allowlist";
export const MAX_ALLOWED_HOSTS = 20;
export const DEFAULT_MODE_WARNING = "Edit files and run commands in this workspace without asking each time. It cannot leave the workspace folder, and the network stays off.";

export type AllowlistParse = { ok: true; hosts: string[] } | { ok: false; error: string };

const HOME_SUFFIXES = [".local", ".lan", ".home", ".home.arpa", ".internal", ".localhost", ".intranet", ".corp", ".private"];
const LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

function problemWith(entry: string): string | null {
  const shown = entry.length > 40 ? `${entry.slice(0, 40)}...` : entry;
  if (entry.includes("*")) return `"${shown}" has a wildcard. Name each site exactly, like registry.npmjs.org.`;
  if (entry.includes(":") || /^\d+(\.\d+){3}$/.test(entry) || /^\[.*\]$/.test(entry)) return `"${shown}" is a network address, or has a port or a scheme. Use a host name like pypi.org.`;
  if (/[/@?#\s]/.test(entry) || entry.endsWith(".")) return `"${shown}" is not a plain host name. Enter just the name, like pypi.org, with no https://, path or port.`;
  if (entry.length > 253) return `"${shown}" is too long to be a host name.`;
  const labels = entry.split(".");
  if (labels.length < 2) return `"${shown}" is not a full site name. Use a name like pypi.org.`;
  if (HOME_SUFFIXES.some((suffix) => entry.endsWith(suffix))) return `"${shown}" is a name on a home network. Only sites on the internet can be allowed.`;
  if (labels.some((label) => !LABEL.test(label))) return `"${shown}" is not a valid host name. Use letters, numbers and dashes, like registry.npmjs.org.`;
  if (!/^[a-z][a-z0-9-]*$/.test(labels[labels.length - 1]!)) return `"${shown}" is not a valid host name. It must end in a name like .org or .com.`;
  return null;
}

/** Splits on commas, spaces and new lines, lowercases, drops duplicates, and refuses the first entry that is not an exact internet host name. */
export function parseNetworkAllowlist(raw: unknown): AllowlistParse {
  if (typeof raw !== "string") return { ok: false, error: "The sites must be host names separated by commas or new lines." };
  const hosts: string[] = [];
  for (const piece of raw.split(/[\s,]+/)) {
    const entry = piece.trim().toLowerCase();
    if (entry === "") continue;
    const problem = problemWith(entry);
    if (problem) return { ok: false, error: problem };
    if (!hosts.includes(entry)) hosts.push(entry);
  }
  if (hosts.length > MAX_ALLOWED_HOSTS) return { ok: false, error: `That is ${hosts.length} sites. At most ${MAX_ALLOWED_HOSTS} can be allowed.` };
  return { ok: true, hosts };
}

/** The household's list as stored; an invalid stored value reads as empty (no network), never as a guess. */
export function householdAllowedHosts(): string[] {
  const parsed = parseNetworkAllowlist(getHouseholdSettingValue(NETWORK_ALLOWLIST_KEY) ?? "");
  return parsed.ok ? parsed.hosts : [];
}

/** The list a person's session may carry: only an adult (owner, admin or adult) gets it. */
export function allowedHostsForPerson(person: { id: string; role: string } | null | undefined): string[] {
  if (!person) return [];
  const row = db.select().from(people).where(and(eq(people.id, person.id), isNull(people.deletedAt))).get();
  if (!row || !isOutsideAgentAudience(row)) return [];
  return householdAllowedHosts();
}

export type NetworkAllowlistState = "none" | "enforced" | "not_enforced" | "unknown";
export interface NetworkAllowlistReading { hosts: string[]; state: NetworkAllowlistState; say: string }

/** What to say about the list, following only what the Stack reports (`network_policies` on its sandbox runtime reply). */
export function networkAllowlistReading(hosts: string[], runtime: RuntimeReading): NetworkAllowlistReading {
  if (hosts.length === 0) return { hosts, state: "none", say: "The coding helper has no network. Name sites here to let it reach them." };
  if (runtime.kind === "unreachable") return { hosts, state: "unknown", say: "Home cannot ask the engine right now, so it cannot say whether these sites are enforced. They are saved." };
  const serves = runtime.kind === "ok" && Array.isArray(runtime.network_policies) && runtime.network_policies.includes("hosts");
  if (!serves) return { hosts, state: "not_enforced", say: "Not enforced yet by this engine. The sites are saved and sent along, but the coding helper still has no network until the engine is updated." };
  return { hosts, state: "enforced", say: `The coding helper may reach only these sites: ${hosts.join(", ")}.` };
}

/** The CODE-11 warning for the riskiest modes. Follows the setting and the Stack: the network is described as open to named sites only when the Stack says it enforces them. */
export function codeModeWarning(input: { hosts: string[]; runtime: RuntimeReading }): string {
  if (networkAllowlistReading(input.hosts, input.runtime).state !== "enforced") return DEFAULT_MODE_WARNING;
  return `${DEFAULT_MODE_WARNING.replace("and the network stays off.", `and the network stays off except these sites an admin allowed: ${input.hosts.join(", ")}.`)}`;
}

/** What one session may claim about its own sandbox: only the Stack's create (or get) reply for that machine counts. `reply` is null until a machine was made or found in this process. */
export function sessionNetworkReading(wanted: string[], reply: { hosts: string[]; enforced: boolean } | null): NetworkAllowlistReading {
  if (reply === null) {
    if (wanted.length === 0) return { hosts: [], state: "none", say: "This session has no network." };
    return { hosts: wanted, state: "unknown", say: "The sandbox has not started yet, so nothing is claimed about the allowed sites." };
  }
  if (reply.enforced && reply.hosts.length > 0) return { hosts: reply.hosts, state: "enforced", say: `This session may reach only these sites: ${reply.hosts.join(", ")}.` };
  if (wanted.length === 0) return { hosts: [], state: "none", say: "This session has no network." };
  return { hosts: wanted, state: "not_enforced", say: "Not enforced: the engine did not confirm the allowed sites for this session, so it has no network." };
}
