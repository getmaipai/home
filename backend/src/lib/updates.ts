// Step 10: "the updates projection" (plan 4.15/2.4) - one check a day
// against GitHub's own public release API for `getmaipai/home`, "listed
// on the privacy page as the only periodic outbound call" (lib/
// privacy.ts's own header already documents there being none - this is
// that one exception, and adding it here without a matching row there
// would violate the org's own "adding an outbound endpoint updates the
// privacy page in the same commit" rule).
//
// Scoped to the APP only. The plan's full projection also names
// packages (D's store), models (the catalogue), and sidecars (pinned
// with the app) - none of those have anything real to check against
// yet: no package catalog is live (getmaipai/catalog is a separate,
// not-yet-consuming repo), lib/modelCatalog.ts is a static, hand-
// maintained list with no "latest version" concept of its own, and
// sidecars are declared as "pinned with the app" (i.e. they follow
// whatever the app's own release settles on, not tracked separately).
// Building a projection for data sources that don't exist yet would be
// exactly the kind of speculative code CLAUDE.md's own "don't design
// for hypothetical future requirements" warns against - documented as
// deferred in docs/BACKLOG.md, not silently skipped.
//
// An owner or admin installs one from the Updates page (lib/homeSelfUpdate.ts,
// through the root keeper), with the installer, or through scripts/ship.sh.
import { readFileSync } from "node:fs";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { appUpdateState } from "@/db/schema";
import { trigger } from "@/lib/notifications";
import { tryConsume } from "@/lib/rateLimiter";
import { listDevicesByKind } from "@/lib/devices";
import { getDeviceState } from "@/lib/deviceStates";
import { getHouseholdSettingValue } from "@/lib/settings";

// ROBOT-UPDATES-01: the same unauthenticated GitHub release check, now
// parameterised by repo. Each repo has its own cached `app_update_state`
// row and its own rate-limit bucket, so a burst of checks on one never
// uses up the other's allowance.
interface ReleaseTarget {
  rowId: string;
  repo: string;
  limitKey: string;
}
const APP_TARGET: ReleaseTarget = { rowId: "app", repo: "getmaipai/home", limitKey: "updates:github-release-check" };
const BOT_TARGET: ReleaseTarget = { rowId: "bot", repo: "getmaipai/stackchan", limitKey: "updates:github-release-check:bot" };
const NO_RELEASE_MESSAGE = "no release has been published yet";
const githubApiUrl =(repo: string) => `https://api.github.com/repos/${repo}/releases/latest`;

// "Every integration gets a rate limiter at its single choke point"
// (CLAUDE.md > Third-party services). One check a day from the core job
// is well within this on its own; the real target is POST /api/updates/
// check (routes/updates.ts), which any owner/admin (or a backups.run
// grant holder) could otherwise call in a tight loop with no cooldown.
// A small burst allowance (checking a few times in a row while testing
// a setting) with a slow refill - GitHub's own unauthenticated limit is
// 60/hour, and a household has no reason to come remotely close to it.
const GITHUB_RATE_LIMIT = { capacity: 5, refillPerSecond: 1 / 3600 };
const FETCH_TIMEOUT_MS = 5_000;

// Bumped by the release skill at cut time (getmaipai/.github's own
// tooling, a separate repo) - 0.1.0 until then, the same placeholder
// every package.json in this monorepo already carries. Read fresh on
// every check rather than cached at module load, so a test (or a real
// release process) that changes it takes effect without a restart.
function installedVersion(): string {
  return installedTag() ?? "0.1.0";
}

let installedTagUrl: URL = new URL("../../../.installed-tag", import.meta.url);
/** Test hook: point the installed-tag reader at another file (null restores the real one). */
export function __setInstalledTagPathForTests(path: string | null): void {
  installedTagUrl = path ? new URL(`file://${path}`) : new URL("../../../.installed-tag", import.meta.url);
}

/** The installed build's label (a release tag or `sha-<7>`), or null when no install record can be read (a dev checkout). */
export function installedTag(): string | null {
  const override = (globalThis as { __MAIPAI_INSTALLED_VERSION__?: string }).__MAIPAI_INSTALLED_VERSION__;
  if (override) return override;
  // The installer records the running build in `.installed-tag` beside backend/.
  try {
    return readFileSync(installedTagUrl, "utf8").trim() || null;
  } catch {
    return null;
  }
}

let previousTagUrl: URL = new URL("../../../.previous-tag", import.meta.url);
/** Test hook: point the previous-tag reader at another file (null restores the real one). */
export function __setPreviousTagPathForTests(path: string | null): void {
  previousTagUrl = path ? new URL(`file://${path}`) : new URL("../../../.previous-tag", import.meta.url);
}

/** The build that was live before the installed one (the installer's `.previous-tag`), or null when none is recorded
 * or it equals the running build. lib/homeSelfUpdate.ts decides whether it can be gone back to. */
export function previousTag(): string | null {
  try {
    const tag = readFileSync(previousTagUrl, "utf8").trim();
    return tag && tag !== installedTag() ? tag : null;
  } catch {
    return null;
  }
}

let releaseNotesDir: URL = new URL("../../../docs/releases/", import.meta.url);
/** Test hook: read release notes from another folder (null restores docs/releases). */
export function __setReleaseNotesDirForTests(path: string | null): void {
  releaseNotesDir = path ? new URL(`file://${path.replace(/\/?$/, "/")}`) : new URL("../../../docs/releases/", import.meta.url);
}

/** OPS-04: the plain-words note for a release tag (docs/releases/<tag>.md), or null when there is none. Only real tags are read. */
export function releaseNoteFor(tag: string | null): string | null {
  if (!tag || !/^v\d+\.\d+\.\d+$/.test(tag)) return null;
  try {
    return readFileSync(new URL(`${tag}.md`, releaseNotesDir), "utf8").trim() || null;
  } catch {
    return null;
  }
}

/** OPS-04 guard: the release tags that have no plain-words note in the notes folder (default docs/releases). Tags that are not v<major>.<minor>.<patch> are ignored. */
export function releasesWithoutNote(tags: string[], dir?: string): string[] {
  const base = dir ? new URL(`file://${dir.replace(/\/?$/, "/")}`) : releaseNotesDir;
  return tags.filter((tag) => /^v\d+\.\d+\.\d+$/.test(tag)).filter((tag) => {
    try {
      return !readFileSync(new URL(`${tag}.md`, base), "utf8").trim();
    } catch {
      return true;
    }
  });
}

export interface UpdateAsset {
  name: string;
  url: string;
  /** GitHub's own release-asset digest, when it provides one
   * ("sha256:<hex>") - null when it doesn't, never computed by this
   * hub itself (that would mean downloading the whole asset just to
   * check for an update, defeating the point of a lightweight check). */
  digest: string | null;
}

export interface UpdateProjection {
  installed: string;
  latest: string | null;
  summary: string | null;
  url: string | null;
  assets: UpdateAsset[];
  /** No other channel exists yet - GitHub Releases has no beta/nightly
   * concept this project uses today. */
  channel: "stable";
  /** Home does not install from this projection; the household owner
   * runs the install command from this computer. */
  progress: null;
  /** No prerequisites are currently represented in the update projection. */
  needs: string[];
  blockedBy: string | null;
  checkedAt: string | null;
  error: string | null;
}

interface GitHubReleaseAsset {
  name: string;
  browser_download_url: string;
  digest?: string | null;
}
interface GitHubRelease {
  tag_name: string;
  html_url: string;
  body: string | null;
  assets: GitHubReleaseAsset[];
}

interface StoredState {
  checkedAt: string | null;
  latestVersion: string | null;
  latestUrl: string | null;
  latestSummary: string | null;
  error: string | null;
  notifiedVersion?: string | null;
  assetsJson?: string | null;
}

interface UpsertFields {
  checkedAt: string;
  latestVersion: string | null;
  latestUrl: string | null;
  latestSummary: string | null;
  error: string | null;
  /** Issue #40: persisted alongside the rest of the checked state so
   * cachedUpdateProjection() (every GET /api/updates/) can read them
   * back, instead of only ever existing in the transient projection
   * built for the immediate POST /api/updates/check response. */
  assets: UpdateAsset[];
}

/** The one write path for `app_update_state` - a code review (2026-09-06)
 * found the success/404/catch branches of checkForAppUpdate() each
 * hand-rolling a near-identical upsert, three copies that would have to
 * be kept in sync by hand (and one already was, missing this field,
 * until the review caught it). `notifiedVersion` is read-modify-write
 * (never overwritten by this function itself) so a plain state update
 * never has to know or re-supply whether a notification already fired. */
function upsertState(rowId: string, fields: UpsertFields): void {
  const { assets, ...rest } = fields;
  const values = { ...rest, assetsJson: JSON.stringify(assets) };
  db.insert(appUpdateState)
    .values({ id: rowId, ...values })
    .onConflictDoUpdate({ target: appUpdateState.id, set: values })
    .run();
}

function currentNotifiedVersion(): string | null {
  return db.select({ v: appUpdateState.notifiedVersion }).from(appUpdateState).where(eq(appUpdateState.id, APP_TARGET.rowId)).get()?.v ?? null;
}

function markNotified(version: string): void {
  db.update(appUpdateState).set({ notifiedVersion: version }).where(eq(appUpdateState.id, APP_TARGET.rowId)).run();
}

// Fully anchored (`$` at the end, not just `^v?` at the start): a code
// review (2026-09-06) found the original, end-unanchored regex parsing
// "v0.2.0-rc.1" identically to a clean "v0.2.0", silently ignoring the
// prerelease suffix. GitHub's own releases/latest endpoint already
// excludes prereleases and drafts by default, but if a maintainer ever
// marks one manually (or that default ever changes), this makes a
// prerelease tag fail to parse - `isNewerVersion()` already treats an
// unparseable tag as "not newer," so a prerelease is simply never
// offered as an update, never miscompared as an equal-or-newer stable
// one.
function parseSemver(tag: string): [number, number, number] | null {
  const match = /^v?(\d+)\.(\d+)\.(\d+)$/.exec(tag);
  if (!match) return null;
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

/** True when `latest` is genuinely newer than `installed` - never a
 * string comparison ("0.9.0" < "0.10.0" lexicographically fails). Ties
 * or an unparseable tag are "not newer": a malformed release tag must
 * never be treated as an update worth notifying about. */
export function isNewerVersion(installed: string, latest: string): boolean {
  const a = parseSemver(installed);
  const b = parseSemver(latest);
  if (!a || !b) return false;
  for (let i = 0; i < 3; i++) {
    if (b[i]! > a[i]!) return true;
    if (b[i]! < a[i]!) return false;
  }
  return false;
}

const compareVerdicts = new Map<string, boolean>();

/** Whether the latest release is really newer than what runs. A release-tag install compares versions; a `sha-<7>` install
 * (a shipped commit, not a tag) asks GitHub whether the latest release tag is ahead of that commit, once per pair and
 * remembered, so a hub that runs a commit newer than the latest tag never nags. Never throws; an unknown answer is false. */
export async function appUpdateAvailable(projection: Pick<UpdateProjection, "installed" | "latest">): Promise<boolean> {
  const { installed, latest } = projection;
  if (!latest || installed === latest) return false;
  if (parseSemver(installed)) return isNewerVersion(installed, latest);
  const sha = /^sha-([0-9a-f]{7,40})$/.exec(installed)?.[1];
  if (!sha) return false;
  const key = `${sha}...${latest}`;
  const known = compareVerdicts.get(key);
  if (known !== undefined) return known;
  if (!tryConsume("updates:github-compare", GITHUB_RATE_LIMIT)) return false;
  try {
    const res = await fetch(`https://api.github.com/repos/${APP_TARGET.repo}/compare/${key}`, { headers: { Accept: "application/vnd.github+json" }, signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
    if (!res.ok) return false;
    const verdict = ((await res.json()) as { status?: string }).status === "ahead";
    compareVerdicts.set(key, verdict);
    return verdict;
  } catch { return false; }
}

/** The real check: one GET against GitHub's public release API,
 * cached in `app_update_state` so a route reads a fast, already-known
 * answer rather than hitting GitHub on every page load. Never throws -
 * a network failure or a 404 (no release published yet, true today)
 * is recorded as `error` and surfaced in the projection, not thrown
 * past the scheduled job that calls this unattended. Rate-limited and
 * time-bounded: see this file's own top-of-file comments for both. */
export async function checkForAppUpdate(): Promise<UpdateProjection> {
  const limited = await checkRelease(APP_TARGET);
  if (limited) {
    const message = "checked too recently - try again later";
    return projectionFromState({ checkedAt: new Date().toISOString(), latestVersion: null, latestUrl: null, latestSummary: null, error: message });
  }
  return cachedUpdateProjection();
}

/** ROBOT-UPDATES-01: the Bot's own release check, run only when at least
 * one `robot` device is paired (no robot, no request to GitHub about the
 * Bot). Never throws; a failure is recorded on the Bot's own state row
 * and surfaces as `robotsError`, never touching Home's own row. */
export async function checkForBotUpdate(): Promise<void> {
  if (getHouseholdSettingValue("home.robots.enabled") !== true) return;
  if (listDevicesByKind("robot").length === 0) return;
  await checkRelease(BOT_TARGET);
}

/** Everything the daily `updates.check` job and the manual "check now"
 * button run: Home's own release, then the Bot's when a robot is paired.
 * The two are independent, so one failing never skips the other. */
export async function checkForUpdates(): Promise<UpdateProjection> {
  const projection = await checkForAppUpdate();
  await checkForBotUpdate();
  return projection;
}

/** One rate-limited, time-bounded GET of `target.repo`'s latest release,
 * recorded in that repo's own state row. Returns true when the rate
 * limit refused the call (nothing was requested or written). Never
 * throws. Only the app's own target fires `updates.available`; the Bot's
 * release is shown on Settings > Updates, never announced. */
async function checkRelease(target: ReleaseTarget): Promise<boolean> {
  const now = new Date().toISOString();
  const rowId = target.rowId;

  if (!tryConsume(target.limitKey, GITHUB_RATE_LIMIT)) return true;

  try {
    const res = await fetch(githubApiUrl(target.repo), {
      headers: { Accept: "application/vnd.github+json" },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    if (!res.ok) {
      // A 404 here means "no release has been published yet" (true for
      // this project today), not a real error - recorded the same way,
      // since a household's own projection has nothing to show either
      // way, but the wording should say "checked, nothing published"
      // rather than imply something broke.
      const message = res.status === 404 ? NO_RELEASE_MESSAGE : `GitHub returned ${res.status}`;
      upsertState(rowId, { checkedAt: now, latestVersion: null, latestUrl: null, latestSummary: null, error: message, assets: [] });
      return false;
    }
    const release = (await res.json()) as GitHubRelease;
    const assets: UpdateAsset[] = release.assets.map((a) => ({ name: a.name, url: a.browser_download_url, digest: a.digest ?? null }));
    upsertState(rowId, { checkedAt: now, latestVersion: release.tag_name, latestUrl: release.html_url, latestSummary: release.body, error: null, assets });
    if (rowId !== APP_TARGET.rowId) return false;
    // Issue #40: this used to build its own transient projection here
    // (never persisting `assets`), so it was the ONLY caller that ever
    // saw them - every later GET /api/updates/ (cachedUpdateProjection())
    // read the just-upserted row back with no assets column to read them
    // from, and got assets: [] regardless of what the real release had.
    // Reading the row that was just written, the same way every other
    // caller does, means there is exactly one place that turns a stored
    // state row into a projection.
    const projection = cachedUpdateProjection();
    // Fires once per genuine transition to a new version, never once
    // per check - a code review (2026-09-06) found the original version
    // re-notifying every single day forever for the same still-
    // unapplied release, since installation is an owner-run action. The same "notify on
    // open, not on every recheck" discipline lib/issues.ts's
    // raiseIssue() already applies to Repairs items.
    if (projection.latest && isNewerVersion(projection.installed, projection.latest) && currentNotifiedVersion() !== projection.latest) {
      await trigger("updates.available", { version: projection.latest });
      markNotified(projection.latest);
    }
    return false;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    upsertState(rowId, { checkedAt: now, latestVersion: null, latestUrl: null, latestSummary: null, error: message, assets: [] });
    return false;
  }
}

function projectionFromState(state: StoredState): UpdateProjection {
  const installed = installedVersion();
  const latest = state.latestVersion;
  const needsUpdate = latest !== null && isNewerVersion(installed, latest);
  // Issue #40: state.assetsJson round-trips exactly what upsertState()
  // wrote (this hub's own JSON.stringify of UpdateAsset[]) - a parse
  // failure here would mean the row was corrupted some other way, never
  // a real-world input to defend against, but this file's own discipline
  // is "never throw past the scheduled job or route that calls this."
  let assets: UpdateAsset[] = [];
  if (state.assetsJson) {
    try {
      assets = JSON.parse(state.assetsJson) as UpdateAsset[];
    } catch {
      assets = [];
    }
  }
  return {
    installed,
    latest,
    summary: state.latestSummary,
    url: state.latestUrl,
    assets,
    channel: "stable",
    progress: null,
    needs: [],
    // Installation is an owner-run action from this computer.
    blockedBy: needsUpdate ? "Updates are installed by the household owner from this computer. Open Settings, System, Updates and repairs for the current release and the one-line install command." : null,
    checkedAt: state.checkedAt,
    error: state.error,
  };
}

/** Reads the cached last check without hitting GitHub - what a route
 * should call; the daily core job is the only caller of
 * checkForAppUpdate() itself. */
export function cachedUpdateProjection(): UpdateProjection {
  const row = db.select().from(appUpdateState).where(eq(appUpdateState.id, APP_TARGET.rowId)).get();
  if (!row) {
    return projectionFromState({ checkedAt: null, latestVersion: null, latestUrl: null, latestSummary: null, error: null });
  }
  return projectionFromState(row);
}

export interface RobotUpdateRow {
  id: string;
  name: string;
  /** The MaiPai version the robot reports (`app_version`); null when it
   * never has - shown as unknown, never compared. */
  installed: string | null;
  /** The latest MaiPai Bot release tag, or null before a good check. */
  latest: string | null;
  /** The body's own software (Pollen's SDK), shown as detail only. */
  daemonVersion: string | null;
  updateAvailable: boolean;
  /** Set only while an update is available: installing robot updates
   * from Home is ROBOT-UPDATE-APPLY-01, not built. */
  blockedBy: string | null;
  lastChecked: string | null;
}

export interface RobotUpdates {
  robots: RobotUpdateRow[];
  robotsError: string | null;
}

const ROBOT_INSTALL_BLOCKED = "Installing robot updates from Home isn't built yet.";

/** ROBOT-UPDATES-01: one row per paired robot, read from the cached Bot
 * release check (never calls GitHub). A robot that has not reported an
 * `app_version` is unknown and never marked as having an update. */
export function cachedRobotUpdates(): RobotUpdates {
  const robots = listDevicesByKind("robot");
  if (robots.length === 0) return { robots: [], robotsError: null };
  const row = db.select().from(appUpdateState).where(eq(appUpdateState.id, BOT_TARGET.rowId)).get();
  const latest = row?.latestVersion ?? null;
  return {
    robots: robots.map((device) => {
      const state = getDeviceState(device.id);
      const installed = state?.app_version ?? null;
      const updateAvailable = installed !== null && latest !== null && isNewerVersion(installed, latest);
      return {
        id: device.id,
        name: device.name,
        installed,
        latest,
        daemonVersion: state?.daemon_version ?? null,
        updateAvailable,
        blockedBy: updateAvailable ? ROBOT_INSTALL_BLOCKED : null,
        lastChecked: row?.checkedAt ?? null,
      };
    }),
    // "No release published yet" is a checked answer, not a failure (the
    // row's latest stays null and the page says so); only a real failed
    // check is an error.
    robotsError: row?.error && row.error !== NO_RELEASE_MESSAGE ? row.error : null,
  };
}
