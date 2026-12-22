// RECOG-03 (docs/design/recognition-service-2026-12-22.md section 4): Frigate 0.18 events over MQTT become recognize() calls. Listens only
// (frigate/events, frigate/tracked_object_update), never publishes. State lives in memory; pictures are dropped when recognize returns.
import mqtt, { type IClientOptions, type MqttClient } from "mqtt";
import { z } from "zod";
import type { RecognitionResult } from "@maipai/spec/gen/ts/recognition-result.js";
import type { RecognitionRequest } from "@maipai/spec/gen/ts/recognition-request.js";
import { recognize as realRecognize } from "@/lib/perception/recognize";
import { recordPlateVisit, lookupPlate, pruneUnlabeledPlates } from "@/lib/perception/plateMemory";
import { addressLanFetch } from "@/lib/connectors/instances";
import { getHouseholdSettingValue } from "@/lib/settings";
import { FRIGATE_MQTT_LOGIN_KEY, FRIGATE_MQTT_URL_KEY, FRIGATE_URL_KEY } from "@/settings/householdServiceKeys";
import { listCameraAlertRules } from "@/lib/perception/cameraAlertStore";
import { evaluate, type AlertState } from "@/lib/perception/alertRules";
import { trigger } from "@/lib/notifications";
import { db } from "@/db";
import { people } from "@/db/schema";
import { inArray } from "drizzle-orm";
import { speakerAgeBand } from "@/lib/ageBand";

// In-memory cooldown is intentionally reset on restart; losing it is acceptable.
const alertCooldowns = new Map<string, AlertState>();
export async function deliverRecognitionToCameraAlerts(result: RecognitionResult, eventId: string): Promise<void> {
  const now = new Date();
  for (const rule of listCameraAlertRules()) {
    const ctx = { localTime: { day: now.getDay(), hhmm: now.toTimeString().slice(0, 5) }, homeMode: "home" as const, cameraZones: (result as any).zones ?? [], eventId, camera: result.source_id };
    const state = alertCooldowns.get(rule.id) ?? {};
    const verdict = evaluate(rule, result, state, now.getTime(), ctx);
    if (!verdict.send) continue;
    const rows = db.select().from(people).where(inArray(people.id, rule.recipients)).all();
    for (const recipient of rows) if (speakerAgeBand(recipient, now) === "adult") await trigger("camera.alert", { text: verdict.text }, { recipientId: recipient.id, channels: verdict.channels });
    const scopeKey = rule.cooldown.scope === "camera" ? ctx.camera : rule.cooldown.scope === "rule" ? rule.id : eventId;
    state[scopeKey] = now.getTime(); alertCooldowns.set(rule.id, state);
  }
}

const eventSchema = z.object({ type: z.string(), after: z.object({ id: z.string(), camera: z.string() }).passthrough() }).passthrough();
const lprSchema = z.object({ type: z.literal("lpr"), id: z.string(), plate: z.string(), score: z.number().optional(), camera: z.string() }).passthrough();
type EventState = { camera: string; label: string | null; subLabel: string | null; zones: Set<string>; plate: string | null; plateScore: number; topScore: number; lastRecognizedAt: number; endedAt: number; ended: boolean; pending: boolean; timer?: ReturnType<typeof setTimeout> };
export interface IngestSettings { url: string; mqttUrl: string; login?: string }
export interface IngestDeps {
  connect?: (url: string, options: IClientOptions) => MqttClient;
  fetchPicture?: (camera: string) => Promise<Uint8Array | null>;
  fetchEventsAfter?: (seconds: number) => Promise<unknown[]>;
  recognize?: (request: RecognitionRequest, jpeg: Uint8Array) => Promise<RecognitionResult>;
  settings?: () => IngestSettings;
  now?: () => number;
  onResult?: (result: RecognitionResult, eventId: string) => void;
}

export function createFrigateIngest(deps: IngestDeps = {}) {
  const states = new Map<string, EventState>();
  const ring: RecognitionResult[] = [];
  const now = deps.now ?? Date.now;
  const readSettings = deps.settings ?? (() => ({ url: String(getHouseholdSettingValue(FRIGATE_URL_KEY) ?? ""), mqttUrl: String(getHouseholdSettingValue(FRIGATE_MQTT_URL_KEY) ?? ""), login: String(getHouseholdSettingValue(FRIGATE_MQTT_LOGIN_KEY) ?? "") }));
  const getPicture = deps.fetchPicture ?? (async (camera: string) => {
    const url = readSettings().url;
    const conn = addressLanFetch("frigate", url, { withBytes: true, maxBytes: 4 * 1024 * 1024 });
    if (!conn.ok) return null;
    try { const r = await conn.lanFetch(`/api/${encodeURIComponent(camera)}/latest.jpg?h=720`, { headers: { accept: "image/jpeg" } }); return r.ok && r.status >= 200 && r.status < 300 && !r.truncated ? r.bytes ?? null : null; } catch { return null; }
  });
  const getEvents = deps.fetchEventsAfter ?? (async (seconds) => {
    const url = readSettings().url; const conn = addressLanFetch("frigate", url); if (!conn.ok) return [];
    try { const r = await conn.lanFetch(`/api/events?after=${Math.max(0, Math.floor(seconds))}&limit=50`, { headers: { accept: "application/json" } }); if (!r.ok || r.status < 200 || r.status >= 300 || r.truncated) return []; const x = JSON.parse(r.text); return Array.isArray(x) ? x : []; } catch { return []; }
  });
  const recognize = deps.recognize ?? realRecognize;
  let client: MqttClient | null = null; let pruneTimer: ReturnType<typeof setInterval> | null = null; let stopped = false; let connectedOnce = false; let lastStartTimeSeen = 0; let lastFailure = "";
  const warn = (kind: string) => { if (lastFailure !== kind) { lastFailure = kind; console.warn(`[frigate-mqtt] ${kind}`); } };
  const parsePayload = (payload: Buffer) => { try { return JSON.parse(payload.toString("utf8")) as unknown; } catch { return null; } };
  const prune = () => { for (const [id, s] of states) if (s.ended && now() - s.endedAt >= 300_000) { if (s.timer) clearTimeout(s.timer); states.delete(id); } };
  const runRecognition = async (id: string, s: EventState, picture: boolean) => {
    const sourceId = `source-frigate-${s.camera.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "")}`;
    if (s.plate) recordPlateVisit(s.plate, sourceId, id, now());
    const known = s.plate ? lookupPlate(s.plate)?.label ?? null : null;
    const request = { source_id: sourceId, media: { kind: "frigate_event", event_id: id }, context: { surface: "camera", learn: false, deadline_ms: 2500 }, hints: { ...(s.label ? { label: s.label } : {}), zones: [...s.zones], sub_label: s.subLabel, score: s.topScore, ...(s.plate ? { plate: { text: s.plate, score: s.plateScore, known } } : {}) } } as unknown as RecognitionRequest;
    let jpeg: Uint8Array = new Uint8Array(); if (picture) { try { jpeg = await getPicture(s.camera) ?? new Uint8Array(); } catch { jpeg = new Uint8Array(); } }
    try { const result = await recognize(request, jpeg); const seen = { ...result, source_id: result.source_id ?? sourceId, zones: [...s.zones] } as RecognitionResult; ring.push(seen); if (ring.length > 50) ring.shift(); deps.onResult?.(seen, id); } catch { warn("recognize_failed"); } finally { jpeg = new Uint8Array(); }
  };
  const trigger = (id: string, s: EventState, picture: boolean) => {
    if (s.pending || s.ended) return;
    if (now() - s.lastRecognizedAt < 5000 && s.lastRecognizedAt !== 0) { s.pending = true; s.timer = setTimeout(() => { s.pending = false; s.lastRecognizedAt = now(); void runRecognition(id, s, true); }, Math.max(0, 5000 - (now() - s.lastRecognizedAt))); return; }
    s.lastRecognizedAt = now(); void runRecognition(id, s, picture);
  };
  const feedEvent = (raw: unknown, replay = false) => {
    const parsed = eventSchema.safeParse(raw); if (!parsed.success) return;
    const msg = parsed.data; const ev = msg.after as Record<string, unknown>; const id = ev.id as string; const camera = ev.camera as string;
    const start = typeof ev.start_time === "number" ? ev.start_time : 0; lastStartTimeSeen = Math.max(lastStartTimeSeen, start);
    let s = states.get(id); const fresh = !s;
    if (!s) { s = { camera, label: null, subLabel: null, zones: new Set(), plate: null, plateScore: 0, topScore: 0, lastRecognizedAt: 0, endedAt: 0, ended: false, pending: false }; states.set(id, s); }
    s.camera = camera; s.label = typeof ev.label === "string" ? ev.label : s.label;
    if (Array.isArray(ev.sub_label) && typeof ev.sub_label[0] === "string") s.subLabel = ev.sub_label[0].slice(0, 80); else if (typeof ev.sub_label === "string") s.subLabel = ev.sub_label.slice(0, 80);
    const oldZones = s.zones.size; for (const z of [...(Array.isArray(ev.current_zones) ? ev.current_zones : []), ...(Array.isArray(ev.entered_zones) ? ev.entered_zones : [])]) if (typeof z === "string") s.zones.add(z);
    const oldPlate = s.plate; const oldScore = s.topScore; if (typeof ev.recognized_license_plate === "string" && ev.recognized_license_plate) { s.plate = ev.recognized_license_plate; s.plateScore = typeof ev.recognized_license_plate_score === "number" ? ev.recognized_license_plate_score : 0; }
    if (typeof ev.top_score === "number") s.topScore = ev.top_score;
    if (msg.type === "end") { s.ended = true; s.endedAt = now(); }
    if (ev.false_positive === true) return;
    const changed = fresh || s.zones.size > oldZones || (!oldPlate && !!s.plate) || s.topScore - oldScore >= .1;
    if (changed) trigger(id, s, !(replay && s.ended));
    prune();
  };
  const onMessage = (_topic: string, payload: Buffer) => { const raw = parsePayload(payload); if (raw === null) return; if (_topic === "frigate/events") feedEvent(raw); else { const p = lprSchema.safeParse(raw); if (!p.success) return; const s = states.get(p.data.id); if (!s || s.ended || s.plate) return; s.plate = p.data.plate; s.plateScore = p.data.score ?? 0; trigger(p.data.id, s, true); } };
  const catchup = async () => { try { const rows = await getEvents(lastStartTimeSeen); for (const row of rows) feedEvent({ type: "new", before: {}, after: row }, true); } catch { warn("catchup_failed"); } };
  return {
    start() { if (client || stopped) return; pruneTimer = setInterval(() => { pruneUnlabeledPlates(now()); }, 86400000); pruneTimer.unref?.(); const cfg = readSettings(); if (!cfg.mqttUrl || !cfg.url) return; const options: IClientOptions = { reconnectPeriod: 1000, ...(cfg.login ? { username: cfg.login.split(":", 1)[0], password: cfg.login.slice(cfg.login.indexOf(":") + 1) } : {}) }; client = (deps.connect ?? mqtt.connect)(cfg.mqttUrl, options); client.on("connect", () => { lastFailure = ""; client?.subscribe(["frigate/events", "frigate/tracked_object_update"]); if (connectedOnce) void catchup(); else connectedOnce = true; }); client.on("message", onMessage); client.on("error", () => warn("connection_failed")); client.on("close", () => { if (!stopped) warn("connection_closed"); }); },
    async stop() { stopped = true; if (pruneTimer) clearInterval(pruneTimer); pruneTimer = null; for (const s of states.values()) if (s.timer) clearTimeout(s.timer); if (client) await new Promise<void>(resolve => client!.end(true, {}, () => resolve())); client = null; },
    recent() { return [...ring]; },
  };
}

let moduleIngest: ReturnType<typeof createFrigateIngest> | null = null;
export function startFrigateIngestFromSettings(overrides: Partial<IngestDeps> = {}): () => Promise<void> {
  const cfg = overrides.settings?.() ?? { url: String(getHouseholdSettingValue(FRIGATE_URL_KEY) ?? ""), mqttUrl: String(getHouseholdSettingValue(FRIGATE_MQTT_URL_KEY) ?? ""), login: String(getHouseholdSettingValue(FRIGATE_MQTT_LOGIN_KEY) ?? "") };
  if (!cfg.url || !cfg.mqttUrl) return async () => undefined;
  moduleIngest = createFrigateIngest({ ...overrides, settings: () => cfg }); moduleIngest.start(); return async () => { await moduleIngest?.stop(); moduleIngest = null; };
}
let recentForTests: RecognitionResult[] | null = null;
/** Test hook: stand in for the live ring of recent Frigate results. */
export function __setRecentFrigateRecognitionsForTests(results: RecognitionResult[] | null): void { recentForTests = results; }
/** Recent Frigate results, each carrying the Frigate zones it was seen in as `zones` (in memory only, never stored). */
export function recentFrigateRecognitions(): RecognitionResult[] { return recentForTests ?? moduleIngest?.recent() ?? []; }
