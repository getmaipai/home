import { useQuery } from "@tanstack/react-query";
import { i18n } from "@lingui/core";
import { api, isOwnerOrAdminRole, type Roster, type UpdateProjection } from "@/lib/api";
import { pendingReleaseRows, type UpdateRow } from "@/apps/settings/updatesData";

export const UPDATES_PATH = "/updates";
const REFRESH_MS = 10 * 60 * 1000;

/** Home and Stack releases waiting for an owner or admin. Reads the same `["updates"]` query the Updates page uses (no second checker),
 * so opening the page and the rail's entry always agree. Empty for everyone else and while loading or failed. */
export function usePendingUpdates(person: Pick<Roster, "role">): UpdateRow[] {
  const query = useQuery<UpdateProjection>({ queryKey: ["updates"], queryFn: () => api.updates(), enabled: isOwnerOrAdminRole(person.role), refetchInterval: REFRESH_MS, staleTime: REFRESH_MS / 2 });
  return query.data ? pendingReleaseRows(query.data) : [];
}

/** The rail's entry while something is waiting: the name says what it is, the amber mark makes it the one thing to look at. */
export function updatesRailDestination(pending: readonly UpdateRow[]): { id: string; label: string; icon: string; href: string; group: string }[] {
  return pending.length === 0 ? [] : [{ id: UPDATES_PATH, label: i18n._({ id: "Update available", message: "Update available" }), icon: "refresh-cw", href: UPDATES_PATH, group: "main" }];
}

export function updatesItemStatus(pending: readonly UpdateRow[]): { title: string; ariaLabel: string; level: "degraded" } | undefined {
  if (pending.length === 0) return undefined;
  const names = pending.map((row) => row.name).join(", ");
  return { level: "degraded", title: i18n._({ id: "{names}: new version ready. Open Updates.", message: "{names}: new version ready. Open Updates.", values: { names } }), ariaLabel: i18n._({ id: "new version ready", message: "new version ready" }) };
}
