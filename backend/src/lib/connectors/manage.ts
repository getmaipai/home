// AGENT-SVC-01: the one place that writes connector instances. Only services that need no password or token are added here;
// anything with a credential goes through the credentials center.
import { and, eq, isNull } from "drizzle-orm";
import { db } from "@/db";
import { integrations } from "@/db/schema";
import { nextHlc } from "@/lib/hlc";
import { instanceLanFetch, type InstanceDeps } from "@/lib/connectors/instances";
import { fetchKumaStatus, KUMA_SLUG, type KumaFailureKind } from "@/lib/uptime/kuma";

export const ADDABLE_TYPE = "uptime_kuma" as const;
export const MAX_INSTANCES = 8;
export const LABEL_MAX = 40;

export type ConnectorView = { id: string; type: string; instance: string; label: string; address: string; status_page: string };
export type ManageResult<T> = { ok: true; value: T } | { ok: false; error: string };

type Row = typeof integrations.$inferSelect;
const view = (row: Row): ConnectorView => {
  let page = "";
  try { page = String((JSON.parse(row.options) as { status_page?: unknown }).status_page ?? ""); } catch { /* an unreadable option shows as empty */ }
  return { id: row.id, type: row.type, instance: row.instance, label: row.label, address: row.address, status_page: page };
};

const live = () => db.select().from(integrations).where(and(eq(integrations.type, ADDABLE_TYPE), isNull(integrations.deletedAt))).all();

export function listConnectors(): ConnectorView[] {
  return live().map(view).sort((a, b) => a.label.localeCompare(b.label));
}

/** A short slug from the label; a slug once used (removed ones too) is never used again. */
function newSlug(label: string): string {
  const base = label.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 32) || "service";
  const used = new Set(db.select({ instance: integrations.instance }).from(integrations).where(eq(integrations.type, ADDABLE_TYPE)).all().map((row) => row.instance));
  let slug = base;
  for (let n = 2; used.has(slug); n++) slug = `${base}-${n}`;
  return slug;
}

export function addConnector(input: { label: string; address: string; statusPage: string }): ManageResult<ConnectorView> {
  const label = input.label.trim(), address = input.address.trim(), page = input.statusPage.trim();
  if (label === "" || label.length > LABEL_MAX) return { ok: false, error: `Give it a name of up to ${LABEL_MAX} characters.` };
  if (!KUMA_SLUG.test(page)) return { ok: false, error: "The status page name uses small letters, numbers, dashes and underscores. It is the last part of the status page's address." };
  if (live().length >= MAX_INSTANCES) return { ok: false, error: `You can add up to ${MAX_INSTANCES}. Remove one first.` };
  const checked = instanceLanFetch({ type: ADDABLE_TYPE, instance: "new", label, address, credentialRef: "", options: {}, virtual: false });
  if (!checked.ok) return { ok: false, error: "Use the numeric address on your home network, for example http://192.168.1.20:3001." };
  const stamp = new Date().toISOString();
  const row = {
    id: crypto.randomUUID(), type: ADDABLE_TYPE, instance: newSlug(label), label, address, credentialRef: "", options: JSON.stringify({ status_page: page }),
    enabled: true, deletedAt: null, provenance: "app", createdAt: stamp, updatedAt: stamp, hlc: nextHlc(),
  };
  db.insert(integrations).values(row).run();
  return { ok: true, value: view(row) };
}

export function removeConnector(id: string): boolean {
  const row = live().find((item) => item.id === id);
  if (!row) return false;
  const stamp = new Date().toISOString();
  db.update(integrations).set({ deletedAt: stamp, enabled: false, updatedAt: stamp, hlc: nextHlc() }).where(eq(integrations.id, id)).run();
  return true;
}

const TEST_LINE: Record<KumaFailureKind, string> = {
  not_configured: "The address or status page name is missing. Remove it and add it again.",
  unreachable: "Home could not reach it. Check that it is on and the address is right.",
  refused: "It refused the request. Check the status page name.",
  timeout: "It took too long to answer. Check that it is on, then test again.",
  bad_response: "It answered with something that is not a status page. Check the status page name.",
};

/** Null when there is no such connector. */
export async function testConnector(id: string, deps: InstanceDeps = {}): Promise<{ ok: boolean; message: string } | null> {
  const row = live().find((item) => item.id === id);
  if (!row) return null;
  const item = view(row);
  const result = await fetchKumaStatus({ type: ADDABLE_TYPE, instance: item.instance, label: item.label, address: item.address, credentialRef: "", options: { status_page: item.status_page }, virtual: false }, deps);
  return result.ok ? { ok: true, message: `Connected. It lists ${result.monitors.length} monitors.` } : { ok: false, message: TEST_LINE[result.kind] };
}
