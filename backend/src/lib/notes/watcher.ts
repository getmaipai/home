import { existsSync, readdirSync, watch, type FSWatcher } from "node:fs";
import { dirname } from "node:path";
import { indexVault, rebuildIndex } from "./index";
import { vaultPath, type VaultRef } from "./vault";

/**
 * Catches edits made outside Home (another editor, a synced folder, a git pull) and re-indexes the vault.
 * One fs.watch per vault folder, a debounce timer per vault, and an hourly sweep that re-hashes every file in case
 * the operating system dropped an event. All of it is bounded: at most MAX_VAULTS watchers and one timer each.
 */
export interface NotesWatcherOptions {
  root?: string;
  /** Quiet time after the last file event before the vault is indexed. */
  debounceMs?: number;
  /** Interval of the hash sweep; 0 turns the interval off. */
  sweepMs?: number;
  /** Delay of the catch-up sweep after start (edits made while Home was down); 0 turns it off. */
  firstSweepMs?: number;
  /** The indexing call; tests pass a counting wrapper. */
  index?: (vault: VaultRef) => void;
  log?: (message: string) => void;
}
export interface NotesWatcher {
  close(): void;
  /** Look for new or missing vault folders, then re-hash one vault per event-loop turn. Resolves when done or closed; a sweep already running is joined, never doubled. */
  sweepNow(): Promise<void>;
  watchedCount(): number;
  pauseEventsForTests(paused: boolean): void;
}
const MAX_VAULTS = 256;
const PERSON_DIR = /^[A-Za-z0-9_-]+$/;
interface Entry { vault: VaultRef; dir: string; watcher: FSWatcher | null; timer: ReturnType<typeof setTimeout> | null }

export function startNotesWatcher(options: NotesWatcherOptions = {}): NotesWatcher {
  const debounceMs = options.debounceMs ?? 750;
  const sweepMs = options.sweepMs ?? 60 * 60 * 1000;
  const firstSweepMs = options.firstSweepMs ?? 30_000;
  const log = options.log ?? ((message: string) => console.warn(message));
  const entries = new Map<string, Entry>();
  const timers = new Set<ReturnType<typeof setTimeout>>();
  let closed = false;
  let paused = false;
  const safeLog = (what: string, error: unknown) => { try { log(`[notes] watcher ${what} (${error instanceof Error ? error.name : "error"})`); } catch { /* logging must never throw */ } };
  const label = (vault: VaultRef) => (vault.scope === "household" ? "household vault" : "person vault");
  const rootOf = (vault: VaultRef) => vaultPath(options.root, vault);
  const index = (vault: VaultRef, full: boolean) => { if (options.index) options.index(vault); else if (full) rebuildIndex(vault); else indexVault(vault); };

  function vaultsOnDisk(): VaultRef[] {
    const found: VaultRef[] = [{ scope: "household" }];
    const peopleDir = dirname(rootOf({ scope: "person", ownerPersonId: "x" }));
    try {
      for (const entry of readdirSync(peopleDir, { withFileTypes: true })) {
        if (entry.isDirectory() && PERSON_DIR.test(entry.name)) found.push({ scope: "person", ownerPersonId: entry.name });
        if (found.length >= MAX_VAULTS) break;
      }
    } catch { /* no people folder yet */ }
    return found;
  }
  const drop = (key: string) => {
    const entry = entries.get(key); if (!entry) return;
    if (entry.timer) { clearTimeout(entry.timer); timers.delete(entry.timer); }
    try { entry.watcher?.close(); } catch { /* already closed */ }
    entries.delete(key);
  };
  function run(entry: Entry, key: string, full = false) {
    if (closed || !entries.has(key)) return;
    try {
      if (!existsSync(entry.dir)) { drop(key); return; }
      index(entry.vault, full);
    } catch (error) { safeLog(`could not index the ${label(entry.vault)}`, error); }
  }
  function schedule(key: string) {
    const entry = entries.get(key); if (!entry || closed || paused) return;
    if (entry.timer) { clearTimeout(entry.timer); timers.delete(entry.timer); }
    const timer = setTimeout(() => { timers.delete(timer); entry.timer = null; run(entry, key); }, debounceMs);
    timer.unref?.(); entry.timer = timer; timers.add(timer);
  }
  function attach(vault: VaultRef) {
    const dir = rootOf(vault); const key = dir;
    if (entries.has(key) || entries.size >= MAX_VAULTS || !existsSync(dir)) return;
    const entry: Entry = { vault, dir, watcher: null, timer: null };
    try {
      entry.watcher = watch(dir, { recursive: true, persistent: false }, (_event, name) => {
        try {
          const file = name ? String(name) : "";
          if (file.split(/[\\/]/).some((part) => part.startsWith("."))) return; // .git, the read-only marker, editor swap files
          schedule(key);
        } catch (error) { safeLog(`event failed in the ${label(vault)}`, error); }
      });
      entry.watcher.on("error", (error) => { safeLog(`stopped watching the ${label(vault)}`, error); drop(key); });
    } catch (error) { safeLog(`could not watch the ${label(vault)}`, error); return; }
    entries.set(key, entry);
  }
  function refresh() {
    const wanted = new Set<string>();
    for (const vault of vaultsOnDisk()) { try { wanted.add(rootOf(vault)); attach(vault); } catch (error) { safeLog("skipped a vault folder", error); } }
    for (const key of [...entries.keys()]) if (!wanted.has(key) || !existsSync(key)) drop(key);
  }
  let sweeping: Promise<void> | null = null;
  const nextTurn = () => new Promise<void>((done) => setImmediate(done));
  function sweepNow(): Promise<void> {
    if (closed) return Promise.resolve();
    if (sweeping) return sweeping;
    const pass = (async () => {
      try { refresh(); } catch (error) { safeLog("refresh failed", error); }
      for (const [key, entry] of [...entries]) {
        await nextTurn();
        if (closed) return;
        run(entry, key, true);
      }
    })().catch((error) => safeLog("sweep failed", error)).finally(() => { sweeping = null; });
    sweeping = pass;
    return pass;
  }

  try { refresh(); } catch (error) { safeLog("start failed", error); }
  let interval: ReturnType<typeof setInterval> | null = null;
  if (sweepMs > 0) { interval = setInterval(() => { void sweepNow(); }, sweepMs); interval.unref?.(); }
  if (firstSweepMs > 0) {
    const first = setTimeout(() => { timers.delete(first); void sweepNow(); }, firstSweepMs);
    first.unref?.(); timers.add(first);
  }
  return {
    close() {
      if (closed) return; closed = true;
      if (interval) clearInterval(interval);
      for (const timer of timers) clearTimeout(timer);
      timers.clear();
      for (const key of [...entries.keys()]) drop(key);
    },
    sweepNow,
    watchedCount: () => entries.size,
    pauseEventsForTests(value: boolean) { paused = value; },
  };
}
