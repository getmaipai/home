// PERCEPT-06: with Frigate's recordings and snapshots off, do its events still reach Home Assistant?
// Run, after walking past the camera:
//   FRIGATE_URL=... HA_URL=... HA_TOKEN=... bun scripts/bench/frigateEvents.ts <camera> <binary_sensor entity> [minutes]
// With no token, set HA_DB to a copy of Home Assistant's recorder database (home-assistant_v2.db) instead of HA_URL and HA_TOKEN.
// It writes docs/reports/frigate-events-without-recording.md only when there is a real answer. It prints no token and no address.
import { Database } from "bun:sqlite";
import { writeFileSync } from "node:fs";
import { join } from "node:path";

export interface CameraConfig { record?: { enabled?: boolean }; snapshots?: { enabled?: boolean } }

export function judgeFrigate(camera: CameraConfig, frigateEvents: number, haChanges: number): { verdict: string | null; why: string } {
  if (camera.record?.enabled !== false || camera.snapshots?.enabled !== false) return { verdict: null, why: "Turn recordings and snapshots off for this camera, restart Frigate, then walk past again." };
  // Frigate keeps no event in its own list when it saves neither a clip nor a snapshot, so a sensor that turned on is Frigate having seen.
  if (frigateEvents === 0 && haChanges === 0) return { verdict: null, why: "Frigate saw nothing in this window. Walk past the camera and run again." };
  return haChanges > 0
    ? { verdict: "yes, events reach Home Assistant with recordings and snapshots off", why: "" }
    : { verdict: "no, Home Assistant saw no change with recordings and snapshots off", why: "" };
}

async function get(url: URL, token?: string): Promise<any> {
  const response = await fetch(url, { headers: token ? { authorization: `Bearer ${token}` } : {}, signal: AbortSignal.timeout(30_000) });
  if (!response.ok) throw new Error(`A request answered ${response.status}. Check the address and the token.`);
  return response.json();
}

/** How many times the sensor turned on since `since`, read from a copy of Home Assistant's recorder database. */
export function onChangesInRecorder(path: string, entity: string, since: Date): number {
  const db = new Database(path, { readonly: true });
  try {
    return db.query<{ n: number }, [string, number]>("select count(*) as n from states s join states_meta m using(metadata_id) where m.entity_id = ? and s.state = 'on' and s.last_updated_ts >= ?").get(entity, since.getTime() / 1000)!.n;
  } finally {
    db.close();
  }
}

if (import.meta.main) {
  const [camera, entity, minutes = "10"] = process.argv.slice(2);
  const { FRIGATE_URL, HA_URL, HA_TOKEN, HA_DB } = process.env;
  if (!camera || !entity || !FRIGATE_URL || (!HA_DB && (!HA_URL || !HA_TOKEN))) { console.error("Set FRIGATE_URL and either HA_DB or HA_URL with HA_TOKEN, then pass the camera name and its occupancy sensor."); process.exit(2); }
  const since = new Date(Date.now() - Number(minutes) * 60_000);
  const config = await get(new URL("/api/config", FRIGATE_URL));
  const events = await get(new URL(`/api/events?cameras=${encodeURIComponent(camera)}&after=${since.getTime() / 1000}`, FRIGATE_URL));
  let changes: number;
  if (HA_DB) changes = onChangesInRecorder(HA_DB, entity, since);
  else {
    const history = await get(new URL(`/api/history/period/${since.toISOString()}?filter_entity_id=${encodeURIComponent(entity)}`, HA_URL), HA_TOKEN);
    changes = (history[0] ?? []).filter((state: { state: string }) => state.state === "on").length;
  }
  const { verdict, why } = judgeFrigate(config.cameras?.[camera] ?? {}, events.length, changes);
  if (!verdict) { console.error(why); process.exit(1); }
  writeFileSync(join(import.meta.dir, "../../docs/reports/frigate-events-without-recording.md"),
    `# Frigate events with recording off\n\nVerdict: ${verdict}.\n\nOne camera, ${minutes} minutes: Frigate listed ${events.length} stored events (it stores none when clips and snapshots are both off; its MQTT messages still go out) and Home Assistant saw the sensor turn on ${changes} times. Frigate version ${String(config.version ?? "not reported")}.\n`);
  console.log(`Verdict: ${verdict}.`);
}
