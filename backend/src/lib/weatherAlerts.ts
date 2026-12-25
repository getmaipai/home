// WEATHER-PORT-05: the one bounded, optional National Weather Service alerts lookup.
import { createHash } from "node:crypto";
import { tryConsume } from "@/lib/rateLimiter";
import { HOME_USER_AGENT } from "@/lib/outbound";
import { trigger } from "@/lib/notifications";
import { getHouseholdSettingSource, getHouseholdSettingValue } from "@/lib/settings";
import { householdHomeSkyInput } from "@/lib/places";
import { db } from "@/db";
import { devices, people } from "@/db/schema";
import { propose } from "@/lib/proactive/propose";
import { eq } from "drizzle-orm";
import { listRobotsPairedUnderPerson } from "@/lib/deviceCommands";
import { quietHours } from "@/lib/notifications";
import { speakerAgeBand } from "@/lib/ageBand";
import { evaluateSafety } from "@/lib/safety";
import { weatherAlertDismissal } from "@/lib/sceneSuppression";
import type { PersonRow } from "@/types";

export interface WeatherAlert { id: string; event: string; headline: string; severity: string; area: string; ends: string | null; /** The event's own tracking code (office, kind, number), the same across every update of one alert. */ vtec?: string | null }
export interface WeatherAlertsDeps { fetch?: typeof fetch; nowMs?: () => number }
const BUCKET = "net:api.weather.gov";
const PACE = { capacity: 1, refillPerSecond: 1 / 300 } as const;
const CACHE_MS = 5 * 60 * 1000;
const BACKOFF_MS = 60 * 60 * 1000;
const cache = new Map<string, { until: number; alerts: WeatherAlert[] }>();
let fetcher: typeof fetch | undefined;
let pausedUntil = 0;
let hasBackedOff = false;

export function __resetWeatherAlertsForTests(): void { cache.clear(); pausedUntil = 0; hasBackedOff = false; }
export function __setWeatherAlertsFetcherForTests(value: typeof fetch | null): void { fetcher = value ?? undefined; }

function text(value: unknown): string { return typeof value === "string" ? value.trim().slice(0, 300) : ""; }
function alertsFrom(body: unknown): WeatherAlert[] {
  const features = body && typeof body === "object" && Array.isArray((body as { features?: unknown }).features) ? (body as { features: unknown[] }).features : [];
  return features.slice(0, 10).flatMap((feature) => {
    if (!feature || typeof feature !== "object") return [];
    const featureRecord = feature as { id?: unknown; properties?: unknown };
    const properties = featureRecord.properties;
    if (!properties || typeof properties !== "object") return [];
    const p = properties as Record<string, unknown>;
    const id = text(featureRecord.id);
    const event = text(p.event); const headline = text(p.headline) || event;
    if (!id || !event || !headline) return [];
    const vtecList = (p.parameters as { VTEC?: unknown } | undefined)?.VTEC;
    const vtec = Array.isArray(vtecList) ? text(vtecList[0]) : "";
    return [{ id, event, headline, severity: text(p.severity) || "Unknown", area: text(p.areaDesc), ends: text(p.ends) || text(p.expires) || null, vtec: vtec || null }];
  });
}

/** US bounding box only; no geocoding or place-name request is made here. */
export function isUsAlertCoordinate(lat: number, lon: number): boolean {
  return Number.isFinite(lat) && Number.isFinite(lon) && lat >= 17 && lat <= 72 && lon >= -180 && lon <= -60 && !(lat < 25 && lon < -150);
}

export async function weatherAlerts(lat: number, lon: number, deps: WeatherAlertsDeps = {}): Promise<WeatherAlert[]> {
  if (!isUsAlertCoordinate(lat, lon)) return [];
  const now = deps.nowMs?.() ?? Date.now();
  const latitude = Number(lat.toFixed(2)); const longitude = Number(lon.toFixed(2));
  const key = `${latitude},${longitude}`;
  const hit = cache.get(key);
  if (hit && hit.until > now) return hit.alerts;
  if (now < pausedUntil || !tryConsume(BUCKET, PACE, now)) return [];
  try {
    const response = await (deps.fetch ?? fetcher ?? fetch)(`https://api.weather.gov/alerts/active?point=${latitude},${longitude}`, {
      method: "GET", headers: { "User-Agent": HOME_USER_AGENT, Accept: "application/geo+json" },
      credentials: "omit", referrerPolicy: "no-referrer", signal: AbortSignal.timeout(8000),
    });
    if ((response.status === 403 || response.status === 429) && !hasBackedOff) { hasBackedOff = true; pausedUntil = now + BACKOFF_MS; return []; }
    if (!response.ok) return [];
    const alerts = alertsFrom(await response.json());
    cache.set(key, { until: now + CACHE_MS, alerts });
    return alerts;
  } catch { return []; }
}

/** Hourly background alert check for the household's configured home place.
 * The switch is checked before any network access; coordinates are never
 * included in notification text or persisted with the notification. */
export async function notifyWeatherAlertsForHome(point: { lat: number; lon: number }): Promise<void> {
  if (!weatherAlertsEnabled()) return;
  const alerts = await weatherAlerts(point.lat, point.lon);
  await notifySevereWeatherAlerts(alerts);
}

export function weatherAlertsEnabled(): boolean {
  const explicit = getHouseholdSettingSource("weather.alerts");
  if (explicit !== undefined) return getHouseholdSettingValue("weather.alerts") === true;
  const home = householdHomeSkyInput();
  return !!home && isUsAlertCoordinate(home.lat, home.lon);
}

const CHILD_ALERT_LINE = "There is a weather warning. Please go to a safe place and find a grown-up.";

function alertTimePhrase(ends: string | null): string | null {
  if (!ends) return null;
  const at = new Date(ends);
  if (!Number.isFinite(at.getTime())) return null;
  return new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit", hour12: true }).format(at).toLowerCase().replace(":00", "");
}

function cleanEvent(event: string): string {
  return event.replace(/[\u0000-\u001f\u007f-\u009f]/g, "").replace(/[^\p{L}\p{N} .,!?;:'()\-]/gu, "").trim().slice(0, 60).toLowerCase() || "weather alert";
}

function robotLine(alert: WeatherAlert): string {
  const time = alertTimePhrase(alert.ends);
  if (!time) return "A severe weather alert is in effect here.";
  const text = `A ${cleanEvent(alert.event)} is in effect here until ${time}.`;
  return evaluateSafety(text, "child").flagged ? "A severe weather alert is in effect here." : text;
}

/** PROACTIVE-01: one alert is one event. The message id changes with every update, so it is never the key: the event's VTEC
 * (office, kind, number) is, and without one the event name and area stand in. A new severity is a new row, so an upgrade speaks again. */
export function alertEventKey(alert: WeatherAlert): string {
  const parts = (alert.vtec ?? "").replace(/^\/|\/$/g, "").split(".");
  if (parts.length >= 6) return parts.slice(2, 6).join(".");
  return "event:" + createHash("sha256").update(`${alert.event.toLowerCase()}|${alert.area.toLowerCase()}`).digest("hex").slice(0, 16);   // a hash: the place never lands in storage
}

/** The governor decides whether, when and where (presence, quiet hours, calls, nearest robot, dials, told once per event). A new
 * message id or a restart is never a change: the fingerprint is the event, and only a new severity or an end time that moves earns an update. */
let proposeDeps: Parameters<typeof propose>[1] = {};
/** Test hook: a no-wait sleep and a fixed writer so a test does not sit through the wake settle. */
export function __setProposeDepsForTests(deps: Parameters<typeof propose>[1]): void { proposeDeps = deps; }

async function announceSevereWeatherAlert(alert: WeatherAlert, severity: string): Promise<void> {
  const now = new Date();
  const endsAt = alertTimePhrase(alert.ends) ? Date.parse(alert.ends!) : now.getTime() + 60 * 60_000;
  const plain = robotLine(alert);
  const time = alertTimePhrase(alert.ends);
  const event = cleanEvent(alert.event);
  for (const robot of db.select({ id: devices.id, personId: devices.personId }).from(devices).where(eq(devices.kind, "robot")).all()) {
    const owner = db.select().from(people).where(eq(people.id, robot.personId)).get() as PersonRow | undefined;
    if (!owner || !listRobotsPairedUnderPerson(owner.id).includes(robot.id)) continue;
    if (weatherAlertDismissal(alert.id, owner.id, now.getTime()) !== "none") continue;
    await propose({
      deviceId: robot.id, label: event.charAt(0).toUpperCase() + event.slice(1), plain, childLine: CHILD_ALERT_LINE, cardKind: "weather_alert",
      what: time ? `a ${event} in effect here until ${time}` : `a ${event} in effect here`, key: event.split(" ")[0], facts: { event, ...(time ? { until: time } : {}) },
      item: { source: severity === "extreme" ? "weather.extreme" : /\bwatch\b/i.test(event) ? "weather.watch" : "weather.severe", fingerprint: `${alertEventKey(alert)}|${severity}`, stateKey: `${severity}|${Math.round(endsAt / 3_600_000)}`, expiresAt: endsAt },
    }, proposeDeps);
  }
}

export async function notifySevereWeatherAlerts(alerts: readonly WeatherAlert[]): Promise<void> {
  if (!weatherAlertsEnabled()) return;
  for (const alert of alerts) {
    const severity = alert.severity.toLowerCase();
    if (!["extreme", "severe"].includes(severity)) continue;
    await trigger("weather.alert", { event: alert.event, headline: alert.headline }, { repeatKey: alertEventKey(alert) });
    await announceSevereWeatherAlert(alert, severity);
  }
}
