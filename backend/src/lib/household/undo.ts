// HOUSEHOLD-TOOLS-00: the undo runners for household writes, merged into journalRunnersFor. Today one kind: withdraw an
// Overseerr request Home made for the person (media). The runner re-reads the person's own address and key, so it can only
// act on the person's own request.
import type { PersonRow } from "@/types";
import { addressLanFetch } from "@/lib/connectors/instances";
import { getHouseholdSettingValue, getSettingValueForPerson } from "@/lib/settings";
import { OVERSEERR_API_KEY, OVERSEERR_URL_KEY } from "@/settings/householdServiceKeys";

type Runner = (restore: { kind: string; [k: string]: unknown }, snapshot: unknown) => Promise<void>;
export type HouseholdUndoDeps = { fetch?: (input: string, init: RequestInit) => Promise<Response> };

export function householdRunnersFor(actor: Pick<PersonRow, "id">, deps: HouseholdUndoDeps = {}): Record<string, Runner> {
  const overseerrDelete: Runner = async (restore) => {
    const requestId = restore.requestId;
    if (typeof requestId !== "number" || !Number.isInteger(requestId) || requestId <= 0) throw new Error("that request cannot be withdrawn");
    const key = getSettingValueForPerson(actor.id, OVERSEERR_API_KEY);
    if (typeof key !== "string" || key.trim() === "") throw new Error("Overseerr is not linked; add your key in Settings");
    const conn = addressLanFetch("overseerr", getHouseholdSettingValue(OVERSEERR_URL_KEY), { allowDelete: true, ...(deps.fetch === undefined ? {} : { fetch: deps.fetch }) });
    if (!conn.ok) throw new Error(conn.message);
    const result = await conn.lanFetch(`/api/v1/request/${requestId}`, { method: "DELETE", headers: { "x-api-key": key.trim(), accept: "application/json" } });
    if (!result.ok || result.status < 200 || result.status >= 300) throw new Error("Overseerr did not withdraw the request");
  };
  return { overseerr_request_delete: overseerrDelete };
}
