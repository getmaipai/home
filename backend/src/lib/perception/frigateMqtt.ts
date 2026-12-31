// RECOG-03 (docs/design/recognition-service-2026-12-22.md section 4): Frigate 0.18 events become recognize() calls. The default source is
// Frigate's own websocket (/ws on the sign-in port) with a viewer sign-in, read-only by Frigate's roles; MQTT is optional for a household
// that already has a broker. Never sends anything but onConnect. State lives in memory; pictures are dropped when recognize returns.
import mqtt, { type IClientOptions, type MqttClient } from "mqtt";
import { z } from "zod";
import type { RecognitionResult } from "@maipai/spec/gen/ts/recognition-result.js";
import type { RecognitionRequest } from "@maipai/spec/gen/ts/recognition-request.js";
import { recognize as realRecognize } from "@/lib/perception/recognize";
import { recordPlateVisit, lookupPlate, pruneUnlabeledPlates } from "@/lib/perception/plateMemory";
import { addressLanFetch } from "@/lib/connectors/instances";
import { getHouseholdSettingValue } from "@/lib/settings";
import { FRIGATE_LOGIN_KEY, FRIGATE_NO_SIGNIN_KEY, FRIGATE_MQTT_LOGIN_KEY, FRIGATE_MQTT_URL_KEY, FRIGATE_URL_KEY } from "@/settings/householdServiceKeys";
import { listCameraAlertRules } from "@/lib/perception/cameraAlertStore";
import { evaluate, type AlertState } from "@/lib/perception/alertRules";
import { createRepeatGuard } from "@/lib/perception/alertRepeat";
import { peekHouseRegistries } from "@/lib/house/cache";
import { trigger } from "@/lib/notifications";
import { db } from "@/db";
import { people } from "@/db/schema";
import { inArray } from "drizzle-orm";
import { speakerAgeBand } from "@/lib/ageBand";
import { createFrigateSession, type FrigateSessionDeps } from "@/lib/perception/frigateSession";
import { __recordWhereSighting } from "@/lib/whereIs";
import { seenLately } from "@/lib/perception/recentlySeen";

// In-memory cooldown is intentionally reset on restart; losing it is acceptable.
const alertCooldowns = new Map<string, AlertState>();
// SHB-05 (docs/design/smart-home-bots-and-cameras-2026-12-31.md section 4): one notice per object, one per area, again only after the area was quiet.
type RuleExtra = { areas?: string[]; trigger?: "entered" | "present"; rearm_seconds?: number };
type AlertRule = ReturnType<typeof listCameraAlertRules>[number];
export type CameraAlertMeta = { moving?: boolean; area?: string | null; now?: number };
let repeatGuard = createRepeatGuard();
// A rule that names its own cameras (a Frigate place such as the four driveway cameras) is one place, like an area.
const repeatScope = (rule: AlertRule, camera: string, area: string | null | undefined): string =>
  area && ((rule as AlertRule & RuleExtra).areas ?? []).includes(area) ? `area:${area}` : rule.cameras.length > 1 && rule.cameras.includes(camera) ? "place" : `camera:${camera}`;
const frigateSourceId = (camera: string): string => `source-frigate-${camera.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "")}`;
/** Test hook: forget every told object and cooldown. */
export function __resetCameraAlertRepeatsForTests(): void { repeatGuard = createRepeatGuard(); alertCooldowns.clear(); }
/** What Frigate already tracks when Home starts was there before anyone could be told; it is marked told, never announced. */
export function seedCameraAlertRepeats(events: Array<{ eventId: string; camera: string; area: string | null }>, now: number): void {
  const rules = listCameraAlertRules().filter((rule) => rule.enabled && !!(rule as AlertRule & RuleExtra).trigger);
  repeatGuard.seed(rules.flatMap((rule) => events.map((event) => ({ ruleId: rule.id, scope: repeatScope(rule, frigateSourceId(event.camera), event.area), objectId: event.eventId }))), now);
}
export async function deliverRecognitionToCameraAlerts(result: RecognitionResult, eventId: string, only?: (rule: AlertRule) => boolean, meta?: CameraAlertMeta): Promise<void> {
  const nowMs = meta?.now ?? Date.now();
  const now = new Date(nowMs);
  // A camera that recognized only people seen in the last few minutes is not reporting a walk-in. A robot's own notices (`only`) are already filtered.
  const known = only ? [] : (result.people ?? []).map((person) => person.known?.person_id).filter((id): id is string => !!id);
  const fresh = known.filter((id) => !seenLately(id, nowMs));
  const residentsBack = known.length > 0 && known.length === result.people!.length && fresh.length === 0;
  for (const rule of listCameraAlertRules().filter((one) => only?.(one) ?? true)) {
    if (residentsBack && rule.id.startsWith("alert-rule-walk-in-")) continue;
    const extra = rule as AlertRule & RuleExtra;
    const ctx = { localTime: { day: now.getDay(), hhmm: now.toTimeString().slice(0, 5) }, homeMode: "home" as const, cameraZones: (result as any).zones ?? [], eventId, camera: result.source_id, area: meta?.area ?? null };
    // A rule with a trigger is paced by the repeat guard alone, so the guard sees every matching sighting; the cooldown would hide them.
    const state = extra.trigger ? {} : alertCooldowns.get(rule.id) ?? {};
    const verdict = evaluate(rule, result, state, nowMs, ctx);
    if (!verdict.send) continue;
    if (extra.trigger && !repeatGuard.shouldAlert({ ruleId: rule.id, scope: repeatScope(rule, ctx.camera, ctx.area), objectId: eventId, moving: meta?.moving ?? true, trigger: extra.trigger, rearmSeconds: extra.rearm_seconds ?? 600, now: nowMs })) continue;
    // SHB-06: an alert a person made for themselves goes to that person only, and never outside the home.
    const ownerId = (rule as AlertRule & { owner?: string }).owner;
    const rows = db.select().from(people).where(inArray(people.id, ownerId ? [ownerId] : rule.recipients)).all();
    if (ownerId && verdict.channels) verdict.channels = verdict.channels.filter((channel) => channel === "in_app" || channel === "robot");
    const repeat = extra.trigger ? { repeatKey: repeatGuard.repeatKey({ ruleId: rule.id, objectId: eventId }) } : {};
    for (const recipient of rows) if (speakerAgeBand(recipient, now) === "adult") await trigger("camera.alert", { text: verdict.text }, { recipientId: recipient.id, channels: verdict.channels, ...repeat });
    if (extra.trigger) continue;
    const scopeKey = rule.cooldown.scope === "camera" ? ctx.camera : rule.cooldown.scope === "rule" ? rule.id : eventId;
    state[scopeKey] = nowMs; alertCooldowns.set(rule.id, state);
  }
}

const eventSchema = z.object({ type: z.string(), after: z.object({ id: z.string(), camera: z.string() }).passthrough() }).passthrough();
const lprSchema = z.object({ type: z.literal("lpr"), id: z.string(), plate: z.string(), score: z.number().optional(), camera: z.string() }).passthrough();
type EventState = { camera: string; label: string | null; subLabel: string | null; zones: Set<string>; plate: string | null; plateScore: number; topScore: number; stationary: boolean; lastRecognizedAt: number; endedAt: number; ended: boolean; pending: boolean; timer?: ReturnType<typeof setTimeout> };
/** `login` is the optional MQTT broker sign-in; `frigateLogin` is the Frigate viewer sign-in (name:password) for the websocket and API. */
/** `noSignIn`: the household opted in to watching a Frigate whose own sign-in is turned off; never assumed. */
export interface IngestSettings { url: string; mqttUrl: string; login?: string; frigateLogin?: string; noSignIn?: boolean }
export interface IngestDeps {
  connect?: (url: string, options: IClientOptions) => MqttClient;
  fetchPicture?: (camera: string) => Promise<Uint8Array | null>;
  fetchEventsAfter?: (seconds: number) => Promise<unknown[]>;
  recognize?: (request: RecognitionRequest, jpeg: Uint8Array) => Promise<RecognitionResult>;
  settings?: () => IngestSettings;
  now?: () => number;
  onResult?: (result: RecognitionResult, eventId: string, meta: { moving: boolean; area: string | null }) => void;
  /** SHB-05: the Home Assistant area a Frigate camera is in, when Home knows it. */
  areaOf?: (camera: string) => string | null;
  /** SHB-05: the events Frigate is tracking right now, read once per connect. */
  fetchInProgress?: () => Promise<unknown[]>;
  seedRepeats?: (events: Array<{ eventId: string; camera: string; area: string | null }>, now: number) => void;
  sessionHttp?: FrigateSessionDeps["http"];
  openSocket?: (url: string, headers: Record<string, string>) => SocketLike;
}
export type SocketLike = { send(data: string): void; close(): void; onopen?: (() => void) | null; onmessage?: ((event: { data: string }) => void) | null; onclose?: (() => void) | null; onerror?: (() => void) | null };
let currentStatus: { source: "websocket" | "mqtt" | "off"; connected: boolean; role: string | null; problem: null | "login_refused" | "admin_login" | "unreachable" | "auth_off" | "no_signin" } = { source: "off", connected: false, role: null, problem: null };
export function frigateIngestStatus() { return { ...currentStatus }; }

export function createFrigateIngest(deps: IngestDeps = {}) {
  const states = new Map<string, EventState>();
  const ring: RecognitionResult[] = [];
  const now = deps.now ?? Date.now;
  const readSettings = deps.settings ?? (() => ({ url: String(getHouseholdSettingValue(FRIGATE_URL_KEY) ?? ""), mqttUrl: String(getHouseholdSettingValue(FRIGATE_MQTT_URL_KEY) ?? ""), login: String(getHouseholdSettingValue(FRIGATE_MQTT_LOGIN_KEY) ?? ""), frigateLogin: String(getHouseholdSettingValue(FRIGATE_LOGIN_KEY) ?? ""), noSignIn: getHouseholdSettingValue(FRIGATE_NO_SIGNIN_KEY) === true }));
  const session = createFrigateSession({ url: () => readSettings().url, login: () => readSettings().frigateLogin ?? "", allowNoSignIn: () => readSettings().noSignIn === true, http: deps.sessionHttp });
  const getPicture = deps.fetchPicture ?? (async (camera: string) => { try { const r = await session.request(`/api/${encodeURIComponent(camera)}/latest.jpg?h=720`, { headers: { accept: "image/jpeg" } }); return r.ok && r.status && r.status >= 200 && r.status < 300 && !r.truncated ? r.bytes ?? new TextEncoder().encode(r.text ?? "") : null; } catch { return null; } });
  const getEvents = deps.fetchEventsAfter ?? (async (seconds) => {
    try { const r = await session.request(`/api/events?after=${Math.max(0, Math.floor(seconds))}&limit=50`, { headers: { accept: "application/json" } }); if (!r.ok || !r.status || r.status < 200 || r.status >= 300 || r.truncated) return []; const x = JSON.parse(r.text ?? ""); return Array.isArray(x) ? x : []; } catch { return []; }
  });
  const recognize = deps.recognize ?? realRecognize;
  const areaOf = deps.areaOf ?? ((camera: string): string | null => {
    try { const id = `camera.${camera.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "")}`; return peekHouseRegistries()?.entities.find((entity) => entity.id === id)?.area ?? null; } catch { return null; }
  });
  const getInProgress = deps.fetchInProgress ?? (async () => {
    try { const r = await session.request("/api/events?in_progress=1&limit=100", { headers: { accept: "application/json" } }); if (!r.ok || !r.status || r.status < 200 || r.status >= 300 || r.truncated) return []; const x = JSON.parse(r.text ?? ""); return Array.isArray(x) ? x : []; } catch { return []; }
  });
  let client: MqttClient | null = null; let socket: SocketLike | null = null; let reconnectTimer: ReturnType<typeof setTimeout> | null = null; let pruneTimer: ReturnType<typeof setInterval> | null = null; let stopped = false; let connectedOnce = false; let lastStartTimeSeen = 0; let lastFailure = ""; let retry = 1000;
  const warn = (kind: string) => { if (lastFailure !== kind) { lastFailure = kind; console.warn(`[frigate] ${kind}`); } };
  const parsePayload = (payload: Buffer) => { try { return JSON.parse(payload.toString("utf8")) as unknown; } catch { return null; } };
  const prune = () => { for (const [id, s] of states) if (s.ended && now() - s.endedAt >= 300_000) { if (s.timer) clearTimeout(s.timer); states.delete(id); } };
  const runRecognition = async (id: string, s: EventState, picture: boolean) => {
    const sourceId = `source-frigate-${s.camera.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "")}`;
    if (s.plate) recordPlateVisit(s.plate, sourceId, id, now());
    const known = s.plate ? lookupPlate(s.plate)?.label ?? null : null;
    const request = { source_id: sourceId, media: { kind: "frigate_event", event_id: id }, context: { surface: "camera", learn: false, deadline_ms: 2500 }, hints: { ...(s.label ? { label: s.label } : {}), zones: [...s.zones], sub_label: s.subLabel, score: s.topScore, ...(s.plate ? { plate: { text: s.plate, score: s.plateScore, known } } : {}) } } as unknown as RecognitionRequest;
    let jpeg: Uint8Array = new Uint8Array(); if (picture) { try { jpeg = await getPicture(s.camera) ?? new Uint8Array(); } catch { jpeg = new Uint8Array(); } }
    try { const result = await recognize(request, jpeg); const seen = { ...result, source_id: result.source_id ?? sourceId, zones: [...s.zones] } as RecognitionResult; ring.push(seen); if (ring.length > 50) ring.shift(); for (const object of seen.objects ?? []) __recordWhereSighting(object.label, s.camera, now()); deps.onResult?.(seen, id, { moving: !s.stationary, area: areaOf(s.camera) }); } catch { warn("recognize_failed"); } finally { jpeg = new Uint8Array(); }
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
    if (!s) { s = { camera, label: null, subLabel: null, zones: new Set(), plate: null, plateScore: 0, topScore: 0, stationary: false, lastRecognizedAt: 0, endedAt: 0, ended: false, pending: false }; states.set(id, s); }
    s.camera = camera; s.label = typeof ev.label === "string" ? ev.label : s.label;
    if (Array.isArray(ev.sub_label) && typeof ev.sub_label[0] === "string") s.subLabel = ev.sub_label[0].slice(0, 80); else if (typeof ev.sub_label === "string") s.subLabel = ev.sub_label.slice(0, 80);
    const oldZones = s.zones.size; for (const z of [...(Array.isArray(ev.current_zones) ? ev.current_zones : []), ...(Array.isArray(ev.entered_zones) ? ev.entered_zones : [])]) if (typeof z === "string") s.zones.add(z);
    const oldPlate = s.plate; const oldScore = s.topScore; if (typeof ev.recognized_license_plate === "string" && ev.recognized_license_plate) { s.plate = ev.recognized_license_plate; s.plateScore = typeof ev.recognized_license_plate_score === "number" ? ev.recognized_license_plate_score : 0; }
    if (typeof ev.top_score === "number") s.topScore = ev.top_score;
    s.stationary = ev.stationary === true;
    if (msg.type === "end") { s.ended = true; s.endedAt = now(); }
    if (ev.false_positive === true) return;
    const changed = fresh || s.zones.size > oldZones || (!oldPlate && !!s.plate) || s.topScore - oldScore >= .1;
    if (changed) trigger(id, s, !(replay && s.ended));
    prune();
  };
  const handle = (kind: "events" | "tracked_object_update", raw: unknown) => { if (kind === "events") feedEvent(raw); else { const p = lprSchema.safeParse(raw); if (!p.success) return; const s = states.get(p.data.id); if (!s || s.ended || s.plate) return; s.plate = p.data.plate; s.plateScore = p.data.score ?? 0; trigger(p.data.id, s, true); } };
  const onMessage = (_topic: string, payload: Buffer) => { const raw = parsePayload(payload); if (raw === null) return; if (_topic === "frigate/events") handle("events", raw); else if (_topic === "frigate/tracked_object_update") handle("tracked_object_update", raw); };
  const seedInProgress = async () => {
    try {
      const rows = (await getInProgress()).filter((row): row is { id: string; camera: string } => !!row && typeof (row as { id?: unknown }).id === "string" && typeof (row as { camera?: unknown }).camera === "string");
      (deps.seedRepeats ?? seedCameraAlertRepeats)(rows.map((row) => ({ eventId: row.id, camera: row.camera, area: areaOf(row.camera) })), now());
    } catch { warn("seed_failed"); }
  };
  const catchup = async () => { try { const rows = await getEvents(lastStartTimeSeen); for (const row of rows) feedEvent({ type: "new", before: {}, after: row }, true); } catch { warn("catchup_failed"); } };
  return {
    start() { if (client || socket || stopped) return; pruneTimer = setInterval(() => { pruneUnlabeledPlates(now()); }, 86400000); pruneTimer.unref?.(); const cfg = readSettings(); if (!cfg.url) return; if (cfg.mqttUrl) { currentStatus = { source: "mqtt", connected: false, role: null, problem: null }; const options: IClientOptions = { reconnectPeriod: 1000, ...(cfg.login ? { username: cfg.login.split(":", 1)[0], password: cfg.login.slice(cfg.login.indexOf(":") + 1) } : {}) }; client = (deps.connect ?? mqtt.connect)(cfg.mqttUrl, options); client.on("connect", () => { currentStatus.connected = true; lastFailure = ""; client?.subscribe(["frigate/events", "frigate/tracked_object_update"]); void seedInProgress().then(() => { if (connectedOnce) void catchup(); else connectedOnce = true; }); }); client.on("message", onMessage); client.on("error", () => warn("connection_failed")); client.on("close", () => { currentStatus.connected = false; if (!stopped) warn("connection_closed"); }); return; } if (!(cfg.frigateLogin ?? "") && !cfg.noSignIn) { currentStatus = { source: "off", connected: false, role: null, problem: null }; return; } currentStatus = { source: "websocket", connected: false, role: null, problem: null }; void connectSocket(); },
    async stop() { stopped = true; if (reconnectTimer) clearTimeout(reconnectTimer); if (pruneTimer) clearInterval(pruneTimer); pruneTimer = null; socket?.close(); socket = null; for (const s of states.values()) if (s.timer) clearTimeout(s.timer); if (client) await new Promise<void>(resolve => client!.end(true, {}, () => resolve())); client = null; currentStatus = { source: "off", connected: false, role: null, problem: null }; },
    recent() { return [...ring]; },
  };
  async function connectSocket() { if (stopped) return; const target = session.guardedAddress(); if (!target) { currentStatus.problem = "unreachable"; schedule(); return; } const cfg = readSettings(); const headers: Record<string, string> = {};
    if ((cfg.frigateLogin ?? "").includes(":")) {
      const auth = await session.signIn();
      if (session.authOff()) {
        // Frigate answered 404 to /api/login: its authentication is turned off. Never fall back unless the household opted in.
        if (!cfg.noSignIn) { currentStatus.problem = "auth_off"; warn("sign-in is turned off in Frigate (its login page answered 404); turn on authentication in Frigate, or turn on Frigate without sign-in in Settings"); schedule(300_000); return; }
        currentStatus.problem = "no_signin"; warn("sign-in is turned off in Frigate; watching without sign-in because the household turned that on");
      } else if (!auth.ok || auth.status !== 200 || !session.cookie()) { currentStatus.problem = auth.status === 401 ? "login_refused" : "unreachable"; schedule(auth.status === 401 ? 300_000 : retry); return; }
      else headers.Cookie = session.cookie()!;
    } else { currentStatus.problem = "no_signin"; warn("watching without a Frigate sign-in because the household turned that on"); }
    const role = await session.profile(); currentStatus.role = role; if (role === "admin") { currentStatus.problem = "admin_login"; warn("Frigate sign-in has the admin role; use a viewer user, Home only needs to watch."); } const wsUrl = `ws://${target.host}:${target.port}/ws`; const opener = deps.openSocket ?? ((u, headers) => new WebSocket(u, { headers } as any) as unknown as SocketLike); const s = opener(wsUrl, headers); socket = s; s.onopen = () => { retry = 1000; currentStatus.connected = true; s.send(JSON.stringify({ topic: "onConnect", message: "", retain: false })); void seedInProgress().then(() => { if (connectedOnce) void catchup(); else connectedOnce = true; }); const timer = setTimeout(() => { if (socket === s) { s.close(); } }, 12 * 60 * 60 * 1000); timer.unref?.(); }; s.onmessage = e => { try { const frame = JSON.parse(String(e.data)); if (frame.topic !== "events" && frame.topic !== "tracked_object_update") return; handle(frame.topic, JSON.parse(frame.payload)); } catch {} }; const lost = () => { if (socket !== s) return; currentStatus.connected = false; socket = null; schedule(); }; s.onclose = lost; s.onerror = lost; }
  function schedule(delay = retry) { if (stopped || reconnectTimer) return; reconnectTimer = setTimeout(() => { reconnectTimer = null; retry = Math.min(30_000, retry * 2); void connectSocket(); }, delay); reconnectTimer.unref?.(); }
}

let moduleIngest: ReturnType<typeof createFrigateIngest> | null = null;
export function startFrigateIngestFromSettings(overrides: Partial<IngestDeps> = {}): () => Promise<void> {
  const cfg = overrides.settings?.() ?? { url: String(getHouseholdSettingValue(FRIGATE_URL_KEY) ?? ""), mqttUrl: String(getHouseholdSettingValue(FRIGATE_MQTT_URL_KEY) ?? ""), login: String(getHouseholdSettingValue(FRIGATE_MQTT_LOGIN_KEY) ?? ""), frigateLogin: String(getHouseholdSettingValue(FRIGATE_LOGIN_KEY) ?? ""), noSignIn: getHouseholdSettingValue(FRIGATE_NO_SIGNIN_KEY) === true };
  if (!cfg.url || (!cfg.mqttUrl && !cfg.frigateLogin && !cfg.noSignIn)) return async () => undefined;
  moduleIngest = createFrigateIngest({ ...overrides, settings: () => cfg }); moduleIngest.start(); return async () => { await moduleIngest?.stop(); moduleIngest = null; };
}
let recentForTests: RecognitionResult[] | null = null;
/** Test hook: stand in for the live ring of recent Frigate results. */
export function __setRecentFrigateRecognitionsForTests(results: RecognitionResult[] | null): void { recentForTests = results; }
/** Recent Frigate results, each carrying the Frigate zones it was seen in as `zones` (in memory only, never stored). */
export function recentFrigateRecognitions(): RecognitionResult[] { return recentForTests ?? moduleIngest?.recent() ?? []; }
