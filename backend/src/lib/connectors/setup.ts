// INTEG-P1: confirm, test, reauth and options for a connector instance. One row per connected service, plus the virtual `default`
// that reads the household's existing home keys, so nothing that works today stops working. Secrets stay in settings; only their key name
// travels in a returned value.
import { and, eq, isNull } from "drizzle-orm";
import { db } from "@/db";
import { integrations } from "@/db/schema";
import { nextHlc } from "@/lib/hlc";
import { addressLanFetch, listInstances, resolveInstance, DEFAULT_INSTANCE, type ConnectorInstance } from "@/lib/connectors/instances";
import { problemCopy, testLine } from "@/lib/connectors/definitions/copy";
import { getDefinition, listDefinitions } from "@/lib/connectors/definitions/index";
import { plexDefinition } from "@/lib/connectors/definitions/plex";
import { listCards } from "@/lib/connectors/discovery";
import { plexFetch } from "@/lib/connectors/plexPin";
import type { Connection, Problem, TestResult } from "@/lib/connectors/definitions/types";
import { getHouseholdSettingValue, setHouseholdSettingValue } from "@/lib/settings";

export type SetupDeps = { allowAnyAddress?: boolean };
/** What the Settings page shows of one instance. The secret itself never appears here, only where it is kept. */
export type IntegrationView = { id: string; type: string; instance: string; label: string; address: string; unique_id: string; virtual: boolean };
export type TestOutcome = { ok: boolean; role: string; over_privileged?: string; features: string[]; problem?: Problem; message: string };
export type SetupResult<T> = { ok: true; value: T } | { ok: false; error: string; problem?: Problem };

type Row = typeof integrations.$inferSelect;

let deps: SetupDeps | null = null;
/** Test-only: relax the numeric-address rule (a fake host like ha.test is not an IP), or pass null to go back to the default. */
export function __setSetupDepsForTests(next: SetupDeps | null): void { deps = next; }

const use = (): SetupDeps => deps ?? {};
const liveRows = (type: string) => db.select().from(integrations).where(and(eq(integrations.type, type), isNull(integrations.deletedAt))).all();
const optionText = (raw: string, key: string): string => {
  try { const value = (JSON.parse(raw) as Record<string, unknown>)[key]; return typeof value === "string" ? value : ""; } catch { return ""; }
};
const parseOptions = (raw: string): Record<string, string> => {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return {};
    return Object.fromEntries(Object.entries(parsed).filter((entry): entry is [string, string] => typeof entry[1] === "string"));
  } catch { return {}; }
};
const settingText = (key: string): string => { const value = getHouseholdSettingValue(key); return typeof value === "string" ? value.trim() : ""; };

function newSlug(label: string, type: string): string {
  const base = label.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 32) || "service";
  const used = new Set(liveRows(type).map((row) => row.instance));
  let slug = base;
  for (let n = 2; used.has(slug); n++) slug = `${base}-${n}`;
  return slug;
}

/** Every instance of every known type, virtual ones included, sorted by label. */
export function listIntegrationViews(): IntegrationView[] {
  const views: IntegrationView[] = [];
  for (const definition of listDefinitions()) {
    for (const item of listInstances(definition.type)) {
      const row = item.virtual ? null : liveRows(definition.type).find((candidate) => candidate.instance === item.instance) ?? null;
      views.push({ id: item.virtual ? DEFAULT_INSTANCE : row?.id ?? "", type: item.type, instance: item.instance, label: item.label, address: item.address, unique_id: item.virtual ? "" : row ? optionText(row.options, "unique_id") : "", virtual: item.virtual });
    }
  }
  return views.sort((a, b) => a.label.localeCompare(b.label) || a.instance.localeCompare(b.instance));
}

const connectionOf = (item: ConnectorInstance, token: string): Connection => ({ address: item.address.replace(/\/$/, ""), token });

const outcomeOf = (result: TestResult, name: string): TestOutcome => ({
  ok: result.ok,
  role: result.role,
  ...(result.overPrivileged ? { over_privileged: result.overPrivileged } : {}),
  features: result.features,
  ...(result.problem ? { problem: result.problem } : {}),
  message: testLine(name, result),
});

/** Confirms a discovered card or a typed address into a live instance, then tests it before storing anything. */
export async function confirmSetup(input: { type: string; address: string; token: string; label?: string }): Promise<SetupResult<IntegrationView & { test: TestOutcome }>> {
  const definition = getDefinition(input.type);
  if (!definition) return { ok: false, error: "That service type cannot be added here." };
  const address = input.address.trim().replace(/\/$/, "");
  const token = input.token.trim();
  if (token === "") return { ok: false, error: "Enter an API token.", problem: "bad_login" };
  // An https Frigate with no stored pin is allowed through here: identify() below shows its fingerprint to confirm.
  if (!use().allowAnyAddress) { const guard = addressLanFetch(definition.type, address); if (!guard.ok && guard.reason !== "tls_unpinned") return { ok: false, error: "Use a numeric address on your home network, for example http://192.168.1.20:8123." }; }

  const identity = await definition.identify({ address, token });
  if ("problem" in identity) return { ok: false, error: problemCopy[identity.problem], problem: identity.problem };

  const rows = liveRows(definition.type);
  const held = rows.find((row) => optionText(row.options, "unique_id") === identity.uniqueId);
  if (held) {
    const stamp = new Date().toISOString();
    db.update(integrations).set({ address, updatedAt: stamp, hlc: nextHlc() }).where(eq(integrations.id, held.id)).run();
    if (held.credentialRef !== "") setHouseholdSettingValue(held.credentialRef, token);
    if (definition.type === "home_assistant") setHouseholdSettingValue("home.base_url", address);
    return { ok: true, value: { ...viewOf(held), unique_id: identity.uniqueId, address, test: await testIntegration(definition.type, held.instance) ?? emptyOutcome() } };
  }
  if (rows.length > 0) return { ok: false, error: "There is already one connected. Remove it first." };

  const tested = await definition.test({ address, token });
  if (!tested.ok) return { ok: false, error: testLine(definition.name, tested), ...(tested.problem ? { problem: tested.problem } : {}) };

  const label = (input.label ?? "").trim() || identity.label || definition.name;
  // INTEG: each definition names its own secret and address settings; Home Assistant keeps its legacy keys.
  const credentialRef = definition.credentialKey ?? (definition.type === "home_assistant" ? "home.access_token" : "");
  const addressKey = definition.addressKey ?? (definition.type === "home_assistant" ? "home.base_url" : "");
  if (credentialRef) setHouseholdSettingValue(credentialRef, token);
  if (addressKey) setHouseholdSettingValue(addressKey, address);
  const stamp = new Date().toISOString();
  const row = { id: crypto.randomUUID(), type: definition.type, instance: newSlug(label, definition.type), label, address, credentialRef, options: JSON.stringify({ unique_id: identity.uniqueId }), enabled: true, deletedAt: null, provenance: "app", createdAt: stamp, updatedAt: stamp, hlc: nextHlc() };
  db.insert(integrations).values(row).run();
  return { ok: true, value: { ...viewOf(row), unique_id: identity.uniqueId, test: outcomeOf(tested, definition.name) } };
}

const viewOf = (row: Row): IntegrationView => ({ id: row.id, type: row.type, instance: row.instance, label: row.label, address: row.address, unique_id: optionText(row.options, "unique_id"), virtual: false });
const emptyOutcome = (): TestOutcome => ({ ok: false, role: "user", features: [], message: "Home has not tested it yet. Run the test again." });

/** Runs a definition's own test against a stored instance. Null when the type or the instance is unknown. */
export async function testIntegration(type: string, instance: string): Promise<TestOutcome | null> {
  const definition = getDefinition(type);
  const item = resolveInstance(type as ConnectorInstance["type"], instance);
  if (!definition || !item) return null;
  const token = settingText(item.credentialRef);
  return outcomeOf(await definition.test(connectionOf(item, token)), definition.name);
}

/** Swaps in a new token after a refusal: the test runs with the new one first, and only a pass stores it. */
export async function reauthIntegration(type: string, instance: string, token: string): Promise<SetupResult<TestOutcome>> {
  const definition = getDefinition(type);
  const item = resolveInstance(type as ConnectorInstance["type"], instance);
  const fresh = token.trim();
  if (!definition || !item) return { ok: false, error: "That instance is not on the list any more." };
  if (fresh === "") return { ok: false, error: "Enter an API token.", problem: "bad_login" };
  const result = await definition.test(connectionOf(item, fresh));
  if (result.ok && item.credentialRef !== "") setHouseholdSettingValue(item.credentialRef, fresh);
  return { ok: true, value: outcomeOf(result, definition.name) };
}

/** Merges per-type options into a row. `unique_id` belongs to discovery, so a caller cannot overwrite it. */
export function setIntegrationOptions(type: string, instance: string, options: Record<string, string>): boolean {
  const row = liveRows(type).find((candidate) => candidate.instance === instance);
  if (!row) return false;
  const merged = { ...parseOptions(row.options), ...options };
  delete merged.unique_id;
  const stamp = new Date().toISOString();
  db.update(integrations).set({ options: JSON.stringify(merged), updatedAt: stamp, hlc: nextHlc() }).where(eq(integrations.id, row.id)).run();
  return true;
}

/** Points a stored instance at a new address after the service moved on the network. */
export function updateAddressByUniqueId(type: string, uniqueId: string, address: string): boolean {
  const row = liveRows(type).find((candidate) => optionText(candidate.options, "unique_id") === uniqueId);
  if (!row) return false;
  const stamp = new Date().toISOString();
  db.update(integrations).set({ address, updatedAt: stamp, hlc: nextHlc() }).where(eq(integrations.id, row.id)).run();
  if (type === "home_assistant" && row.credentialRef === "home.access_token") setHouseholdSettingValue("home.base_url", address);
  return true;
}

/** INTEG-P9: after a finished Plex PIN sign-in, one live plex row keyed by the server's machine id. The token stays in settings. */
export async function recordPlexInstance(fetchImpl: typeof fetch = plexFetch()): Promise<IntegrationView | null> {
  let address = settingText("household.plex.url").replace(/\/$/, "");
  if (address === "") {
    const card = listCards().find((item) => item.type === "plex");
    if (!card) return null;
    address = card.address.replace(/\/$/, "");
  }
  if (!use().allowAnyAddress && !addressLanFetch("plex", address).ok) return null;

  const identity = await plexDefinition.identify({ address, token: "", fetch: fetchImpl });
  if ("problem" in identity) return null;

  const rows = liveRows("plex");
  const held = rows.find((row) => optionText(row.options, "unique_id") === identity.uniqueId);
  if (held) {
    updateAddressByUniqueId("plex", identity.uniqueId, address);
    return viewOf(liveRows("plex").find((row) => row.id === held.id) ?? held);
  }

  const stamp = new Date().toISOString();
  // One Plex per house: any other live row is repointed at this server instead of adding a second one.
  const other = rows[0];
  if (other) {
    db.update(integrations).set({ address, options: JSON.stringify({ ...parseOptions(other.options), unique_id: identity.uniqueId }), updatedAt: stamp, hlc: nextHlc() }).where(eq(integrations.id, other.id)).run();
    return viewOf(liveRows("plex").find((row) => row.id === other.id) ?? other);
  }

  const label = identity.label || "Plex";
  const row = { id: crypto.randomUUID(), type: "plex", instance: newSlug(label, "plex"), label, address, credentialRef: "", options: JSON.stringify({ unique_id: identity.uniqueId }), enabled: true, deletedAt: null, provenance: "app", createdAt: stamp, updatedAt: stamp, hlc: nextHlc() };
  db.insert(integrations).values(row).run();
  return viewOf(row);
}