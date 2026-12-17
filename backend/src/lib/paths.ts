import { resolve, join } from "node:path";
import { PackageManifest } from "@maipai/spec/gen/ts/manifest.js";
import type { ClassPathSource } from "@maipai/core/src/dataLocation";
import { locateClass, resolveLocations } from "./dataRecord";

// The bundled packages' own source directory - checked into git, never
// per-household data, so it lives here (not under dataDir below) even
// though it's a "path" in the same sense. Moved from lib/plugins.ts
// (session-d-packages-and-store.md step 5) so lib/denoHost.ts can read
// it too without creating a plugins.ts <-> denoHost.ts import cycle
// (plugins.ts's own runPlugin() calls into denoHost.ts for a Tier 1
// package).
export const PACKAGES_DIR = join(import.meta.dir, "..", "..", "packages");

// SEC-2 (code review, 2026-09-06): every `join(PACKAGES_DIR, id, ...)`
// call site (lib/plugins.ts, lib/denoHost.ts, lib/smoke.ts, lib/skills.ts)
// used to trust `id` straight from the route param with no shape check at
// all. Hono matches `/:id/run` on the raw, un-decoded path (a `%2F` isn't
// a segment separator to it) and only percent-decodes the param
// afterward, so `..%2F..%2Fdata%2Fpackages%2Fweather` arrives as
// `id = "../../data/packages/weather"` - reachable straight to
// `join(PACKAGES_DIR, id, "manifest.json")`. The manifest schema's own id
// pattern (spec/schemas/manifest.schema.json) is the one legitimate shape
// a package id can ever have, so it doubles as the one validator every
// PACKAGES_DIR reader now checks first, before any join() or filesystem
// access. `resolve(...).startsWith(PACKAGES_DIR)` alone isn't enough on
// its own (a sibling directory that merely starts with the same prefix,
// e.g. `packages-evil`, would pass it) - this pattern is the real gate.
// Reuses the generated PackageManifest schema's own `id` field validator
// (a review, 2026-09-06, found the first version of this hand-copied the
// regex as a second, independently-typed literal that could silently
// drift from the schema it was meant to mirror) rather than a second
// copy of the pattern.
export function isValidPackageId(id: string): boolean {
  return typeof id === "string" && PackageManifest.shape.id.safeParse(id).success;
}

// `data/` lives at the repo root (gitignored there, see .gitignore), the
// same place the legacy hub kept it. `MAIPAI_DATA_DIR` overrides it, used by
// tests to point at a throwaway directory instead of the real one.
//
// SINGLE-INSTANCE-01 (#194): the default is anchored to this source
// file (backend/src/lib -> the repo root), never to the process's
// working directory. It used to be `resolve(process.cwd(), "../data")`,
// so a hub started by hand from the repo root silently became a new,
// empty hub in the org folder. An empty MAIPAI_DATA_DIR counts as unset
// (an empty string would otherwise resolve against the cwd again).
export const repoRoot = resolve(import.meta.dir, "..", "..", "..");
export const defaultDataDir = join(repoRoot, "data");

// DATA-LOCATION-01a: where each class is, read once at load (lib/dataRecord.ts:
// MAIPAI_DATA_DIR, then this checkout's location record, then <repoRoot>/data).
// lib/bootGuard.ts checks the folders and may adopt an existing household.
export const bootLocations = resolveLocations({ env: process.env, repoRoot });

// DATA-LOCATION-00c: every folder below is a data class (lib/dataClasses.ts,
// the one list) resolved here, never hand-joined. `MAIPAI_BACKUP_DIR` names
// the `backups` folder itself.
const classDirsForTests = new Map<string, string>();
const recordedForTests = new Set<string>();
export function classDir(id: string): string {
  return classDirsForTests.get(id) ?? locateClass(bootLocations, id).path;
}

/** Which of `env`, `record` or `default` decided a class's folder. */
export function classSource(id: string): ClassPathSource {
  if (recordedForTests.has(id)) return "record";
  return locateClass(bootLocations, id).source;
}

/** `recorded` makes the override count as chosen by the location record. */
export function __setClassDirForTests(id: string, dir: string | null, recorded = false): void {
  if (recorded && dir !== null) recordedForTests.add(id);
  else recordedForTests.delete(id);
  if (dir === null) classDirsForTests.delete(id);
  else classDirsForTests.set(id, dir);
}

export const dataDir = classDir("records");

// Backups (2.5) land in a sibling of data/, not inside it: the whole
// point of a backup target is to be somewhere a lost or corrupted data/
// doesn't take it down too, even for this pass's `local` target (a real
// second disk or folder is `MAIPAI_BACKUP_DIR`'s job, same override
// pattern as MAIPAI_DATA_DIR). Tests set MAIPAI_BACKUP_DIR to their own
// throwaway directory (tests/preload.ts), independent of MAIPAI_DATA_DIR's
// throwaway directory, so a test run's backups can never collide with
// another's in the same way a shared `../backups` off two different
// temp data dirs would.
export let backupDir = classDir("backups");

// Step 8: "hub as the interface a robot will use" - a paired device's own
// already-encrypted backup archive, pushed here for cold storage. A
// sibling of backupDir, never a subdirectory INSIDE it: lib/backup.ts's
// listBackups()/pruneBackups() (and, found the hard way, more than one
// test file's own cleanup helper) assume backupDir's contents are a flat
// list of this household's own `.db.enc` files - nesting a directory in
// there broke a plain, non-recursive `rmSync` a sibling test file
// already relied on. A received archive is also real, foreign `.db.enc`
// content this hub cannot decrypt (it doesn't hold the sender's own
// backup key) - one bug away from being swept into this household's own
// retention/prune math if it ever sat in the same flat directory, quite
// apart from the directory-vs-file cleanup hazard.
export let receivedBackupsDir = classDir("received-backups");

// Reserved paths for the former Home chat downloader and supervisor.
// They stay declared until STACK16-G-chat removes the dead importers, but
// Home no longer downloads or runs chat files there.
export let modelsDir = classDir("models");
export let enginesDir = classDir("engines");

// KIWIX-SIDECAR-01: the kiwix-tools binary (kiwix-serve/kiwix-manage),
// Kiwix is a pinned download, not household data, and stays outside the retired engines path.
// itself: llmSupervisor.ts's sweepOrphanEngineProcesses() does a plain
// substring match on every process's command line against enginesDir
// on every boot AND every `bun --hot` reload (Fix A2, 2026-09-07's
// incident note), excluding only chat/embed/tts/background's own live
// pids - a kiwix-serve process spawned under that same directory would
// be a stranger to that list and get SIGKILLed mid-request on the next
// reload, exactly the incident class that note documents for the
// memory engine (JOIN-02). kiwix-serve is a sidecar (sidecars.ts's own
// hot-reload-safe globalThis registry already tracks it), never an
// llmSupervisor-managed engine, so its own directory stays a sibling of
// enginesDir, never a child. The `reference` class is a SEPARATE directory
// again: the
// installed ZIM files a household actually cares about, which
// `SidecarConfig.backupMode` still declares "exclude" (a
// re-provisionable cache like every other engine/model directory), but
// which the location record may put on an external drive or a NAS mount - the
// tool binary never moves with it.
export let kiwixToolsDir = resolve(classDir("sidecars"), "kiwix-tools");
export let defaultReferenceLibraryDir = classDir("reference");

// Fix A5 (docs/dev.md's 2026-09-07 incident note): the hub's own
// structured logs (lib/log.ts), rotated by size and days. Not synced or
// backed up - operational history, not household data - so this stays a
// plain subdirectory of dataDir rather than getting its own env-var
// override the way modelsDir/enginesDir's genuinely large downloads do.
export let logsDir = classDir("logs");

// The wake-word pipeline's shared feature models (melspectrogram +
// embedding) plus per-phrase detectors (2026-09-04, the wake-word plan
// in docs/dev.md): same shape as models/engines above, `voice/wakewords`
// matching the legacy hub's own directory name exactly (`home-legacy.git`
// download.ts's `WAKEWORD_DIR_REL`) since nothing about that path is
// legacy-specific.
export let wakewordDir = classDir("wakeword-models");

// Downloaded face detection and embedding models, served to browser clients.
export let visionDir = classDir("vision-models");

// MINOR-SEARCH-01e-4: the synced blocked-site lists (verified files plus sync state).
export let blockListsDir = classDir("block-lists");

// Silero VAD for utterance endpointing in the Home streaming path.
// Transcription models are owned and downloaded by the Stack.
export let sttDir = classDir("stt-models");

// PROJECT-RUN-01: each project's own artifact files, one subdirectory per
// project id under here. Never synced/backed up on its own - the artifact
// content lives here as plain files, but the durable RECORD (path, gate
// verdict) is the projects table row; per-project subdirectories mean a
// cancelled or failed project's partial files stay isolated from every
// other project's.
export const projectsDir = classDir("projects");

// A package's own cached fetch responses (session-d-packages-and-store.md
// step 3, `lib/packageCache.ts`): one subdirectory per package id under
// here, never a spec-shaped record and never synced or backed up - a cache
// entry is, by definition, reconstructible from the third-party service it
// came from.
export let cacheDir = classDir("cache");

// A Tier 1 package's own writable state (session-d-packages-and-store.md
// step 5, `lib/denoHost.ts`) - node:sqlite files, anything the sandboxed
// Deno process itself persists. Deliberately separate from PACKAGES_DIR
// above (the package's checked-in source, read-only from the sandbox's
// own point of view): a package's Deno process gets `--allow-read` on
// both its source and this directory, but `--allow-write` only on this
// one - it can never write into its own source tree.
//
// A dedicated `state/` subdirectory, NOT `data/packages/<id>/` directly
// (a real gap found by code review after step 6 landed
// `installedPackageVersionDir` below as `data/packages/<id>/versions/
// <version>/`: that made a store-installed Tier 1 package's own SOURCE a
// SUBDIRECTORY of its writable grant, not a sibling, so `--allow-write`
// covered its source tree after all and the "can never write into its
// own source tree" guarantee above was simply false the moment a Tier 1
// package was store-installed rather than bundled - a package's handler
// could persist a backdoor into its own manifest.json/handler.ts across
// restarts). `state/` sits beside `versions/` and `.staging/` below,
// never inside either.
export const tier1PackageDataDir = (packageId: string): string => resolve(classDir("packages"), packageId, "state");

// Step 6's real install layout (`lib/store.ts`): a store-installed
// package's own unpacked SOURCE, one directory per version so a
// rollback is just pointing `lib/packageResolve.ts`'s active-install row
// back at a version whose files are still sitting right here, never a
// re-download. A sibling of `tier1PackageDataDir`'s own `state/`
// directory above, never a parent or child of it - see that constant's
// own comment for why the distinction is load-bearing, not cosmetic.
export const installedPackageVersionDir = (packageId: string, version: string): string =>
  resolve(classDir("packages"), packageId, "versions", version);

// Where a package's tarball is verified and unpacked before it becomes
// the active install - unpacking straight into `installedPackageVersionDir`
// would leave a half-unpacked directory sitting where `packageResolve.ts`
// could pick it up as "active" the moment its DB row is written, if
// anything failed between the two. `lib/store.ts`'s install() unpacks
// here, runs the smoke test against ITS OWN resolved path, and only then
// renames it into place - the identical stage-then-rename shape
// `scripts/refresh-bundled-packages.ts` already uses for the bundled set.
export const installStagingDir = (packageId: string): string => resolve(classDir("packages"), packageId, ".staging");

// A household member's own uploaded voice-cloning sample (2026-09-04):
// real, irreplaceable family data (unlike wakewordDir's re-downloadable
// base models), but still not synced/backed up yet - lib/backup.ts's
// VACUUM INTO only covers hub.db, a real documented gap (docs/dev.md).
export const clonedVoicesDir = classDir("cloned-voices");

// ATT-01a: local upload bytes, grouped by person below the household data
// directory. The complete relative path is validated by lib/attachments.ts
// before it is resolved or used.
export const attachmentsDir = classDir("people-files");

// DATA-LOCATION-02d: the folders above that an online move can switch while
// the hub runs are `let`, and ES modules export live bindings, so every
// importer reads the new folder once a move calls this after its switch.
// (Records, keys and the other offline classes only change across a restart.)
// A module that keeps its own copy of a class folder registers a listener.
const pathListeners: Array<() => void> = [];
export function onClassPathsRefreshed(listener: () => void): void {
  pathListeners.push(listener);
}
export function refreshClassPaths(): void {
  backupDir = classDir("backups");
  receivedBackupsDir = classDir("received-backups");
  modelsDir = classDir("models");
  enginesDir = classDir("engines");
  kiwixToolsDir = resolve(classDir("sidecars"), "kiwix-tools");
  defaultReferenceLibraryDir = classDir("reference");
  logsDir = classDir("logs");
  wakewordDir = classDir("wakeword-models");
  visionDir = classDir("vision-models");
  blockListsDir = classDir("block-lists");
  sttDir = classDir("stt-models");
  cacheDir = classDir("cache");
  for (const listener of pathListeners) listener();
}

// ensureDataDir and statMtimeMs themselves live in @maipai/core/src/paths
// now (core-v0.1.0, since neither reads a product's data layout);
// re-exported here so every existing @/lib/paths import keeps working.
export { ensureDataDir, statMtimeMs } from "@maipai/core/src/paths";
