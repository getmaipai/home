// SHB-04 (owner, 2026-12-31): a home may take its cameras from Home Assistant or from Frigate. This is the Frigate side: the cameras
// Frigate has, and one current picture from one of them, read with the same viewer sign-in the event feed uses. Nothing is stored.
import { createFrigateSession, type FrigateSessionDeps } from "@/lib/perception/frigateSession";
import type { HouseEntity } from "@/lib/house/registry";

export type FrigateCameraDeps = { session?: Pick<ReturnType<typeof createFrigateSession>, "request">; sessionDeps?: FrigateSessionDeps; now?: () => number };
const LIST_TTL_MS = 60_000;
let cached: { at: number; names: string[] } | null = null;
let shared: ReturnType<typeof createFrigateSession> | null = null;
const sessionOf = (deps: FrigateCameraDeps) => deps.session ?? (shared ??= createFrigateSession(deps.sessionDeps));
export function __resetFrigateCamerasForTests(): void { cached = null; shared = null; }
/** Test hook: stand in for the list Frigate would give, as if it had just been read. */
export function __setFrigateCamerasForTests(names: string[]): void { cached = { at: Date.now(), names: [...names].sort() }; }

export const frigateSlug = (name: string): string => name.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "");
/** The id a Frigate camera goes by in Home's lists when Home Assistant has no entity for it. */
export const frigateEntityId = (name: string): string => `frigate.${frigateSlug(name)}`;
const spoken = (name: string): string => { const words = name.replace(/[_-]+/g, " ").trim(); return words.charAt(0).toUpperCase() + words.slice(1); };

/** The camera names Frigate is set up with, kept for a minute. Empty when Frigate is not set up or does not answer. */
export async function listFrigateCameras(deps: FrigateCameraDeps = {}): Promise<string[]> {
  const now = (deps.now ?? Date.now)();
  if (cached && now - cached.at < LIST_TTL_MS) return cached.names;
  try {
    const r = await sessionOf(deps).request("/api/config", { headers: { accept: "application/json" } });
    if (!r.ok || !r.status || r.status < 200 || r.status >= 300 || r.truncated) return cached?.names ?? [];
    const cameras = (JSON.parse(r.text ?? "") as { cameras?: Record<string, { enabled?: boolean }> }).cameras ?? {};
    cached = { at: now, names: Object.entries(cameras).filter(([, value]) => value?.enabled !== false).map(([name]) => name).sort() };
    return cached.names;
  } catch { return cached?.names ?? []; }
}

/** What is already known, without waiting: the last list read, and a fresh read started when it is old or missing. For offer gates. */
export function peekFrigateCameras(deps: FrigateCameraDeps = {}): string[] {
  if (!cached || (deps.now ?? Date.now)() - cached.at >= LIST_TTL_MS) void listFrigateCameras(deps).catch(() => undefined);
  return cached?.names ?? [];
}

/** Frigate cameras as house entities. One that Home Assistant already has (camera.<same name>) is left out: that entity stands for it. */
export function frigateCameraEntities(names: readonly string[], known: readonly Pick<HouseEntity, "id">[]): HouseEntity[] {
  const have = new Set(known.map((entity) => entity.id));
  return names.filter((name) => !have.has(`camera.${frigateSlug(name)}`)).map((name) => ({ id: frigateEntityId(name), area: null, kind: "camera", sensitive: "camera", name: spoken(name), state: "idle", deviceClass: null, rgb: null, brightness: null, sceneMembers: null }) as unknown as HouseEntity);
}

/** One current picture from a Frigate camera, by Frigate's own name for it. */
export async function frigatePicture(name: string, deps: FrigateCameraDeps = {}): Promise<{ ok: true; bytes: Uint8Array } | { ok: false }> {
  try {
    const r = await sessionOf(deps).request(`/api/${encodeURIComponent(name)}/latest.jpg?h=720`, { headers: { accept: "image/jpeg" } });
    return r.ok && r.status && r.status >= 200 && r.status < 300 && !r.truncated && r.bytes && r.bytes.byteLength > 0 ? { ok: true, bytes: r.bytes } : { ok: false };
  } catch { return { ok: false }; }
}
