// A refusal for tools that open a data directory they were handed (the CODE-08 orphan script): the live hub's data is never theirs to open.
// Not a path string match alone: the directory is resolved (realpath), compared with the live install root, with the data dir the running hub's own
// machine lock names (the same lock src/index.ts takes), with a hub.lock marker inside the directory, and with the configured live data dir.
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { join, resolve } from "node:path";
import { hubLockPath, isLiveHub } from "@/lib/instanceLock";

const real = (p: string): string => { try { return realpathSync(resolve(p)); } catch { return resolve(p); } };
const readLock = (path: string): { pid: number; startedAt: number; port: number; dataDir: string; cwd: string } | null => {
  try {
    const v = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
    if (typeof v.pid !== "number" || typeof v.startedAt !== "number") return null;
    return { pid: v.pid, startedAt: v.startedAt, port: Number(v.port ?? 0), dataDir: String(v.dataDir ?? ""), cwd: String(v.cwd ?? "") };
  } catch { return null; }
};

/** The reason this directory must not be opened, or null when it is safe. */
export function liveDataRefusal(dirArg: string, env: Record<string, string | undefined> = process.env): string | null {
  const dir = real(dirArg);
  const within = (root: string): boolean => { const r = real(root); return dir === r || dir.startsWith(`${r}/`); };
  for (const root of [env.MAIPAI_LIVE_INSTALL_ROOT ?? "/usr/local/maipai-home", "/Library/Application Support/maipai"]) if (within(root)) return "it is inside the live install";
  if (env.MAIPAI_LIVE_DATA_DIR && dir === real(env.MAIPAI_LIVE_DATA_DIR)) return "it is the configured live data directory";
  const lock = readLock(hubLockPath(env));
  if (lock && isLiveHub(lock) && lock.dataDir && real(lock.dataDir) === dir) return "a running hub holds this data directory";
  const marker = join(dir, "hub.lock");
  if (existsSync(marker)) { const m = readLock(marker); if (!m || isLiveHub(m)) return "a hub.lock marker sits in this directory"; }
  return null;
}
