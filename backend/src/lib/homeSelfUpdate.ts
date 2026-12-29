// OPS-03: Home asks the root keeper (scripts/keeper/maipai-home-keeper) to update or roll back Home. Home runs without root, so it
// only writes one line into its install's data folder; the keeper and the root helper check it again and do the work.
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { makeDir } from "@/lib/classFolders";
import { appUpdateAvailable, cachedUpdateProjection, installedTag, isNewerVersion, previousTag } from "@/lib/updates";

const DEFAULT_STATUS = "/usr/local/var/maipai-home-keeper/status.json";
// The keeper reads <install root>/data/local-app, wherever the records folder has been moved to.
const DEFAULT_REQUEST = fileURLToPath(new URL("../../../data/local-app/update-request", import.meta.url));
const KEEPER_SILENT_AFTER_S = 120;
const REQUEST_MAX_AGE_S = 600;
const RELEASE_TAG = /^v\d+\.\d+\.\d+$/;
const NOT_HERE = "This install cannot update itself. Run the installer again on the Home computer to turn this on.";

let override: { status: string; request: string } | null = null;
/** Test hook: use these files instead of the keeper's and the install's (null restores the real ones). */
export function __setSelfUpdatePathsForTests(paths: { status: string; request: string } | null): void {
  override = paths;
}
const statusPath = () => override?.status ?? process.env.MAIPAI_KEEPER_STATUS ?? DEFAULT_STATUS;
const requestPath = () => override?.request ?? DEFAULT_REQUEST;

export type SelfUpdateAction = "update" | "rollback";

const Keeper = z.object({ heartbeat: z.number(), updater: z.literal(1) });
const Last = z.object({
  action: z.enum(["update", "rollback"]),
  from: z.string().nullable(),
  to: z.string(),
  result: z.enum(["running", "ok", "failed_unchanged", "rolled_back", "rollback_failed", "refused", "busy", "interrupted"]),
  at: z.number(),
});

function readJson<T>(path: string, schema: z.ZodType<T>): T | null {
  try {
    return schema.parse(JSON.parse(readFileSync(path, "utf8")));
  } catch {
    return null;
  }
}

const now = () => Math.floor(Date.now() / 1000);

function keeperCanUpdate(): boolean {
  if (!installedTag()) return false;
  const status = readJson(statusPath(), Keeper);
  return status !== null && now() - status.heartbeat <= KEEPER_SILENT_AFTER_S;
}

function pendingRequest(): { action: SelfUpdateAction; tag: string } | null {
  try {
    const [action, tag, asked] = readFileSync(requestPath(), "utf8").trim().split(" ");
    if ((action !== "update" && action !== "rollback") || !tag || now() - Number(asked) > REQUEST_MAX_AGE_S) return null;
    return { action, tag };
  } catch {
    return null;
  }
}

const lastResult = () => readJson(join(dirname(statusPath()), "update-result.json"), Last);

/** The version "Go back" would return to. Only one known to be older than what runs: an earlier release number, or a build
 * without one (`sha-`) that this page updated away from. Anything else could move forward and call it going back. */
function rollbackTarget(): string | null {
  const previous = previousTag();
  const installed = installedTag();
  if (!previous || !installed || !RELEASE_TAG.test(installed)) return null;
  if (RELEASE_TAG.test(previous)) return isNewerVersion(previous, installed) ? previous : null;
  const last = lastResult();
  return last?.action === "update" && last.result === "ok" && last.from === previous && last.to === installed ? previous : null;
}

export function selfUpdateState() {
  const available = keeperCanUpdate();
  return {
    available,
    reason: available ? null : NOT_HERE,
    can_rollback: available && rollbackTarget() !== null,
    pending: pendingRequest(),
    last: lastResult(),
  };
}

export async function requestSelfUpdate(action: SelfUpdateAction, tag: string): Promise<{ ok: true; value: { tag: string } } | { ok: false; status: 409 | 503; error: string }> {
  if (!keeperCanUpdate()) return { ok: false, status: 503, error: NOT_HERE };
  if (action === "update") {
    const projection = cachedUpdateProjection();
    if (tag !== projection.latest || !RELEASE_TAG.test(tag) || !(await appUpdateAvailable(projection))) {
      return { ok: false, status: 409, error: "That is not the newest release. Check for updates again." };
    }
  } else if (tag !== rollbackTarget()) {
    return { ok: false, status: 409, error: "There is no earlier version to go back to. Reload the page and look again." };
  }
  // Checked last, with no wait between it and the write, so two presses cannot both get through.
  if (pendingRequest() || lastResult()?.result === "running") {
    return { ok: false, status: 409, error: "An update is already under way. Wait for it to finish." };
  }
  const path = requestPath();
  makeDir(dirname(path), { recursive: true });
  writeFileSync(`${path}.tmp`, `${action} ${tag} ${now()}\n`, { mode: 0o600 });
  renameSync(`${path}.tmp`, path);
  return { ok: true, value: { tag } };
}
