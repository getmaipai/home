import { eq } from "drizzle-orm";
import { ServiceWall } from "@maipai/spec/gen/ts/service-wall.js";
import { db } from "@/db";
import { serviceWalls } from "@/db/schema";
import { nextHlc } from "@/lib/hlc";
import { isYouTubeHost } from "@/lib/liveVideoHosts";
import { HostError } from "@maipai/spec/emulators/ts/host-emulator.js";
import vocab from "@maipai/spec/vocab/service-wall.json";

const policy = vocab.services.youtube;
const failures = new Map<string, number>();
const id = () => `wall-${crypto.randomUUID().replaceAll("-", "").slice(0, 12)}`;
export function declaredServiceHost(manifest: { permissions?: string[] }, host: string): boolean {
  return (manifest.permissions ?? []).some((permission) => permission === `net:${host}`);
}

export function checkServiceWall(host: string): void {
  if (!isYouTubeHost(host)) return;
  const row = db.select().from(serviceWalls).where(eq(serviceWalls.serviceId, host)).get();
  if (!row || Date.parse(row.until) <= Date.now()) return;
  const minutes = Math.max(1, Math.ceil((Date.parse(row.until) - Date.now()) / 60_000));
  throw new HostError("rate_limited", `${host} is paused until ${row.until}. Home will try again in about ${minutes} minute${minutes === 1 ? "" : "s"}.`);
}

/** One response from a host. Only a YouTube host is ever walled; every other package host keeps the shorter backoff in packageHost. Only the answer's status, or the caller's own captcha finding, raises a wall: page text and error
 * wording are never read, and a refusal Home itself made (no status) counts for nothing. */
export function recordServiceWallOutcome(host: string, status: number | undefined, captcha = false): void {
  if (!isYouTubeHost(host)) return;
  const prior = failures.get(host) ?? 0;
  const serverError = status !== undefined && status >= 500;
  const signal = captcha ? "captcha" : status === 429 ? "http_429" : status === 403 ? "http_403_fresh_address" : serverError && prior + 1 >= 3 ? "three_failures_in_a_row" : null;
  if (!signal) {
    if (serverError) failures.set(host, prior + 1);
    else if (status !== undefined) failures.delete(host);
    return;
  }
  const now = new Date();
  const record = ServiceWall.parse({ id: id(), service_id: host, exit_id: "home", signal, since: now.toISOString(), until: new Date(now.getTime() + policy.block_hours * 3_600_000).toISOString(), created_at: now.toISOString(), hlc: nextHlc(), provenance: "host.fetch" });
  const values = { id: record.id, serviceId: record.service_id, exitId: record.exit_id, signal: record.signal, since: record.since, until: record.until, createdAt: record.created_at, hlc: record.hlc, provenance: record.provenance };
  db.insert(serviceWalls).values(values).onConflictDoUpdate({ target: serviceWalls.serviceId, set: values }).run();
  failures.delete(host);
}

export function __resetServiceGateForTests(): void { failures.clear(); db.delete(serviceWalls).run(); }
