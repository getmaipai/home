import type { PersonRow } from "@/types";
import { mayAskWhereThings } from "@/lib/access";
import { DETECTABLE } from "@/lib/findThing";
import { canonicalPlaceLabel, placeThingWeight } from "@/lib/placeLabels";
import { listPlaces } from "@/lib/placeMemory";
import { listCameras, pictureFrom, requireAdultActor, cameraFetch, homeConnection } from "@/lib/perception/cameraSource";
import { recognize } from "@/lib/perception/recognize";
import { getHouseholdSettingValue } from "@/lib/settings";

type Recent = { camera: string; at: number };
const recent = new Map<string, Recent>();
const expiry = new Map<string, ReturnType<typeof setTimeout>>();
let recognizeForTests: typeof recognize | null = null;
export function __setWhereIsRecognizeForTests(fn: typeof recognize | null): void { recognizeForTests = fn; }
const canon = (s: string) => { const x = canonicalPlaceLabel(s).toLowerCase(); return x === "television" ? "tv" : x === "sofa" ? "couch" : x; };
export function __recordWhereSighting(label: string, camera: string, at = Date.now()): void {
  const key = canon(label); if (!key || key === "person") return;
  recent.set(key, { camera, at });
  const oldTimer = expiry.get(key); if (oldTimer) clearTimeout(oldTimer);
  const timer = setTimeout(() => { if ((recent.get(key)?.at ?? Infinity) <= at) recent.delete(key); expiry.delete(key); }, 600_001);
  timer.unref?.(); expiry.set(key, timer);
  for (const [k, v] of recent) if (at - v.at > 600_000) recent.delete(k);
}
export function __resetWhereIsForTests(): void { recent.clear(); recognizeForTests = null; for (const timer of expiry.values()) clearTimeout(timer); expiry.clear(); }

export function parseWhereTarget(text: string): string | null {
  const match = text.toLowerCase().match(/^\s*where(?:\s+is|['’]s)\s+(?:the|my|our)\s+([\p{L}][\p{L}'-]*(?:\s+[\p{L}][\p{L}'-]*){0,2})[?.! ]*$/u);
  if (!match) return null;
  const target = canon(match[1]!);
  return DETECTABLE.has(target) || listPlaces().some(p => p.things.some(t => t.class === "object" && placeThingWeight(t.label) >= 0.4 && canon(t.label) === target)) ? target : null;
}
const age = (ms: number) => { const n = Math.max(1, Math.floor(ms / 60_000)); return n < 60 ? `${n} minute${n === 1 ? "" : "s"}` : `${Math.floor(n / 60)} hour${Math.floor(n / 60) === 1 ? "" : "s"}`; };
function rooms(): Record<string, string> { const raw = getHouseholdSettingValue("perception.camera_rooms"); if (typeof raw !== "string") return {}; try { const x = JSON.parse(raw); return x && typeof x === "object" && !Array.isArray(x) ? x as Record<string,string> : {}; } catch { return {}; } }
async function cameraFriendlyName(id: string): Promise<string> {
  const configured = rooms()[id]; if (configured) return configured;
  const connection = homeConnection(); if (!connection.ok) return "camera";
  try { const response = await cameraFetch(`${connection.baseUrl}/api/states/${id}`, { headers: { authorization: `Bearer ${connection.accessToken}` }, signal: AbortSignal.timeout(1000) }); if (!response.ok) return "camera"; const state = await response.json() as { attributes?: { friendly_name?: unknown } }; return typeof state.attributes?.friendly_name === "string" && state.attributes.friendly_name.trim() ? state.attributes.friendly_name.trim() : "camera"; } catch { return "camera"; }
}

export async function whereIs(actor: PersonRow, target: string): Promise<string | null> {
  const label = canon(target), now = Date.now(), sight = recent.get(label);
  if (!mayAskWhereThings(actor)) return "I can't say where that is.";
  if (sight && now - sight.at > 600_000) recent.delete(label);
  if (sight && now - sight.at <= 600_000) return `I see the ${label} in the ${await cameraFriendlyName(sight.camera)} now.`;
  const places = listPlaces().flatMap(p => p.things.filter(t => canon(t.label) === label && !["person", "dog", "cat"].includes(canon(t.label))).map(t => ({ p, t }))).sort((a,b) => b.t.last_seen_at.localeCompare(a.t.last_seen_at));
  if (places[0]) return `I last saw the ${label} in the ${places[0].p.name} ${age(now - Date.parse(places[0].t.last_seen_at))} ago.`;
  if (!requireAdultActor(actor).ok) return null;
  const cameras = listCameras(), started = Date.now();
  for (const camera of cameras) {
    if (Date.now() - started >= 10_000) break;
    try {
      const picture = await pictureFrom(actor, camera); if (!picture.ok) continue;
      const remaining = Math.max(1, Math.min(4000, 10_000 - (Date.now() - started)));
      const found = await (recognizeForTests ?? recognize)({ source_id: `source-${camera.replace(/[^a-z0-9]+/gi,"-")}`, media: { kind: "inline" }, context: { surface: "camera", asker_id: actor.id, want: ["find"], deadline_ms: remaining, learn: false }, find: { queries: [label] } }, picture.value.bytes);
      if (found.objects.some(o => canon(o.label) === label)) return `I see the ${label} in the ${await cameraFriendlyName(camera)} now.`;
    } catch { /* keep trying within the total budget */ }
  }
  return null;
}
