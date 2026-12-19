// AGENT-SVC-01: the one place that writes connector instances.
import { and, eq, isNull } from "drizzle-orm";
import { db } from "@/db";
import { integrations } from "@/db/schema";
import { nextHlc } from "@/lib/hlc";
import { instanceLanFetch, type InstanceDeps } from "@/lib/connectors/instances";
import { fetchKumaStatus, KUMA_SLUG, type KumaFailureKind } from "@/lib/uptime/kuma";
import { fetchPaperless, type PaperlessResult } from "@/lib/paperless/paperless";
import { fetchMealie, type MealieResult } from "@/lib/mealie/mealie";
import { setHouseholdSettingValue } from "@/lib/settings";

export const ADDABLE_TYPE = "uptime_kuma" as const;
export const MAX_INSTANCES = 8;
export const LABEL_MAX = 40;
export type ServiceType = typeof ADDABLE_TYPE | "paperless" | "mealie";
const TOKEN_KEY: Record<Exclude<ServiceType, typeof ADDABLE_TYPE>, string> = { paperless: "services.paperless.token", mealie: "services.mealie.token" };
export type ConnectorView = { id: string; type: string; instance: string; label: string; address: string; status_page: string };
export type ManageResult<T> = { ok: true; value: T } | { ok: false; error: string };
type Row = typeof integrations.$inferSelect;
const live = (type?: ServiceType) => db.select().from(integrations).where(type ? and(eq(integrations.type, type), isNull(integrations.deletedAt)) : isNull(integrations.deletedAt)).all().filter((row) => row.type === ADDABLE_TYPE || row.type === "paperless" || row.type === "mealie");
const view = (row: Row): ConnectorView => {
  let page = "";
  try { page = String((JSON.parse(row.options) as { status_page?: unknown }).status_page ?? ""); } catch { /* malformed options become empty */ }
  return { id: row.id, type: row.type, instance: row.instance, label: row.label, address: row.address, status_page: page };
};
export function listConnectors(): ConnectorView[] { return live().map(view).sort((a, b) => a.label.localeCompare(b.label)); }
function newSlug(label: string, type: ServiceType): string {
  const base = label.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 32) || "service";
  const used = new Set(db.select({ instance: integrations.instance }).from(integrations).where(eq(integrations.type, type)).all().map((row) => row.instance));
  let slug = base; for (let n = 2; used.has(slug); n++) slug = `${base}-${n}`; return slug;
}
export function addConnector(input: { label: string; address: string; statusPage?: string; type?: ServiceType; token?: string }): ManageResult<ConnectorView> {
  const type = input.type ?? ADDABLE_TYPE, label = input.label.trim(), address = input.address.trim(), page = input.statusPage?.trim() ?? "";
  if (label === "" || label.length > LABEL_MAX) return { ok: false, error: `Give it a name of up to ${LABEL_MAX} characters.` };
  if (type !== ADDABLE_TYPE && type !== "paperless" && type !== "mealie") return { ok: false, error: "That service type cannot be added here." };
  if (type === ADDABLE_TYPE && !KUMA_SLUG.test(page)) return { ok: false, error: "The status page name uses small letters, numbers, dashes and underscores. It is the last part of the status page's address." };
  if (type !== ADDABLE_TYPE && live(type).length > 0) return { ok: false, error: "There is already one connected. Remove the first one before adding another." };
  if (type !== ADDABLE_TYPE && (typeof input.token !== "string" || input.token.trim() === "")) return { ok: false, error: "Enter an API token." };
  if (type === ADDABLE_TYPE && live(type).length >= MAX_INSTANCES) return { ok: false, error: `You can add up to ${MAX_INSTANCES}. Remove one first.` };
  const credentialRef = type === ADDABLE_TYPE ? "" : TOKEN_KEY[type];
  const checked = instanceLanFetch({ type, instance: "new", label, address, credentialRef, options: {}, virtual: false }, { read: type === ADDABLE_TYPE ? undefined : (key) => key === credentialRef ? input.token : undefined });
  if (!checked.ok) return { ok: false, error: "Use a numeric address on your home network, for example http://192.168.1.20:3001." };
  if (type !== ADDABLE_TYPE) {
    const stored = setHouseholdSettingValue(credentialRef, input.token!.trim());
    if (!stored.ok) return { ok: false, error: "Home could not store that token. Try again." };
  }
  const stamp = new Date().toISOString();
  const row = { id: crypto.randomUUID(), type, instance: newSlug(label, type), label, address, credentialRef, options: JSON.stringify(type === ADDABLE_TYPE ? { status_page: page } : {}), enabled: true, deletedAt: null, provenance: "app", createdAt: stamp, updatedAt: stamp, hlc: nextHlc() };
  db.insert(integrations).values(row).run();
  return { ok: true, value: view(row) };
}
export function removeConnector(id: string): boolean {
  const row = live().find((item) => item.id === id); if (!row) return false;
  const stamp = new Date().toISOString();
  db.update(integrations).set({ deletedAt: stamp, enabled: false, updatedAt: stamp, hlc: nextHlc() }).where(eq(integrations.id, id)).run();
  if (row.type === "paperless" || row.type === "mealie") setHouseholdSettingValue(TOKEN_KEY[row.type], "");
  return true;
}
const TEST_LINE: Record<KumaFailureKind, string> = { not_configured: "The address or status page name is missing. Remove it and add it again.", unreachable: "Home could not reach it. Check that it is on and the address is right.", refused: "It refused the request. Check the status page name.", timeout: "It took too long to answer. Check that it is on, then test again.", bad_response: "It answered with something that is not a status page. Check the status page name." };
const TOKEN_REFUSED = "It refused the token. Check the token and test again.";
const UNREACHABLE = "Home could not reach it. Check that it is on and the address is right.";
export async function testConnector(id: string, deps: InstanceDeps = {}): Promise<{ ok: boolean; message: string } | null> {
  const row = live().find((item) => item.id === id); if (!row) return null;
  const item = view(row), instance = { type: row.type as ServiceType, instance: item.instance, label: item.label, address: item.address, credentialRef: row.credentialRef, options: (row.type === ADDABLE_TYPE ? { status_page: item.status_page } : {}) as Record<string, string>, virtual: false };
  if (row.type === "paperless" || row.type === "mealie") {
    const result: PaperlessResult | MealieResult = row.type === "paperless" ? await fetchPaperless(instance, "search", "test", deps) : await fetchMealie(instance, "plan", undefined, deps);
    if (result.ok) return { ok: true, message: "Connected." };
    return { ok: false, message: result.kind === "unauthorized" ? TOKEN_REFUSED : result.kind === "unreachable" ? UNREACHABLE : "Home could not test it. Check the address and token, then try again." };
  }
  const result = await fetchKumaStatus({ ...instance, type: ADDABLE_TYPE, credentialRef: "", options: { status_page: item.status_page } }, deps);
  return result.ok ? { ok: true, message: `Connected. It lists ${result.monitors.length} monitors.` } : { ok: false, message: TEST_LINE[result.kind] };
}
