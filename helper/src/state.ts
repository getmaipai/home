// The helper's own files, under one folder the sandbox can never read: pairing details (never the key), the allow list, running sessions and
// stops waiting to be sent.
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { Level } from "./levels";

export interface Folder { name: string; path: string }
/** `ceiling` is the most this computer may be worked at; folders when nobody set one. */
export interface Config { hub?: string; computerId?: string; ca?: string; ceiling?: Level; folders: Folder[] }
export interface SessionMark { pgid: number }

export const defaultStateDir = (platform: NodeJS.Platform = process.platform): string => process.env.MAIPAI_HELPER_HOME
  ?? (platform === "linux" ? join(process.env.XDG_DATA_HOME || join(homedir(), ".local", "share"), "maipai-helper") : join(homedir(), "Library", "Application Support", "MaiPai Helper"));

export function writeJson(path: string, value: unknown): void {
  writeFileSync(`${path}.tmp`, JSON.stringify(value), { mode: 0o600 });
  renameSync(`${path}.tmp`, path);
}
export function readJson<T>(path: string): T | null {
  try { return JSON.parse(readFileSync(path, "utf8")) as T; } catch { return null; }
}

export function openState(dirIn: string = defaultStateDir()) {
  mkdirSync(dirIn, { recursive: true, mode: 0o700 });
  chmodSync(dirIn, 0o700);
  const dir = realpathSync(dirIn);
  const configPath = join(dir, "config.json");
  const sessionsDir = join(dir, "sessions");
  const stopsPath = join(dir, "pending-stops.json");
  mkdirSync(sessionsDir, { recursive: true, mode: 0o700 });
  const pendingStops = (): string[] => readJson<string[]>(stopsPath) ?? [];
  return {
    dir,
    read: (): Config => readJson<Config>(configPath) ?? { folders: [] },
    write: (config: Config): void => writeJson(configPath, config),
    writeSession: (id: string, mark: SessionMark): void => writeJson(join(sessionsDir, `${id}.json`), mark),
    removeSession: (id: string): void => rmSync(join(sessionsDir, `${id}.json`), { force: true }),
    sessions(): (SessionMark & { id: string })[] {
      if (!existsSync(sessionsDir)) return [];
      return readdirSync(sessionsDir).filter((f) => f.endsWith(".json")).map((f) => ({ id: f.slice(0, -5), ...(readJson<SessionMark>(join(sessionsDir, f)) ?? { pgid: 0 }) }));
    },
    pendingStops,
    addPendingStop: (id: string): void => { if (!pendingStops().includes(id)) writeJson(stopsPath, [...pendingStops(), id]); },
    removePendingStop: (id: string): void => writeJson(stopsPath, pendingStops().filter((s) => s !== id)),
  };
}
export type State = ReturnType<typeof openState>;
