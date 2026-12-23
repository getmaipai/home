// INTEG-P3: what a device did, read from the household's own Home Assistant. One call per device over the same LAN connection the rest of
// the house tool uses, so the guard is unchanged: nothing here reaches a public address.
import { houseInstanceLanFetch } from "./connection";

export type HouseHistoryChange = { state: string; at: string };
export type HouseHistoryResult = { ok: true; changes: HouseHistoryChange[] } | { ok: false; kind: "unreachable" | "refused" | "timeout" };
export type HouseHistoryDeps = { instance?: string };

type WireState = { state?: unknown; last_changed?: unknown; last_updated?: unknown };

/** INTEG-P3: The states one entity took since `since`, oldest first as Home Assistant answers them. */
export async function fetchEntityHistory(entityId: string, since: Date, deps: HouseHistoryDeps = {}): Promise<HouseHistoryResult> {
  if (!/^[a-z_]+\.[a-z0-9_]+$/.test(entityId)) return { ok: false, kind: "refused" };
  const connection = houseInstanceLanFetch(deps.instance ?? "default");
  if (!connection.ok) return { ok: false, kind: "unreachable" };
  const path = `/api/history/period/${encodeURIComponent(since.toISOString())}?filter_entity_id=${encodeURIComponent(entityId)}&minimal_response`;
  const response = await connection.lanFetch(path, { headers: { Authorization: `Bearer ${connection.token}` } });
  if (!response.ok) return { ok: false, kind: response.kind };
  if (response.status < 200 || response.status >= 300 || response.truncated) return { ok: false, kind: "refused" };
  let parsed: unknown;
  try { parsed = JSON.parse(response.text); } catch { return { ok: false, kind: "refused" }; }
  // Home Assistant answers a list of lists (one inner list per time window); a bare list is accepted too.
  const groups: unknown[] = Array.isArray(parsed) && parsed.length > 0 && Array.isArray(parsed[0]) ? (parsed as unknown[][]) : Array.isArray(parsed) ? [parsed] : [];
  const changes: HouseHistoryChange[] = [];
  for (const group of groups) {
    for (const entry of Array.isArray(group) ? group : []) {
      const item = entry as WireState;
      if (!item || typeof item.state !== "string") continue;
      const at = typeof item.last_changed === "string" && item.last_changed ? item.last_changed : typeof item.last_updated === "string" ? item.last_updated : "";
      changes.push({ state: item.state, at });
    }
  }
  return { ok: true, changes };
}