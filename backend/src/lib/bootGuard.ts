import { join } from "node:path";
import { readDataLocation } from "@maipai/core/src/dataLocation";
import { bootLocations, classSource, dataDir, repoRoot } from "@/lib/paths";
import { adoptHousehold, checkClasses, initNewClasses, markEnvFolders } from "@/lib/dataRecord";
import {
  acquireInstanceLock,
  assertDataDirPlacement,
  assertNoLegacyDataDirLock,
  DataDirPlacementError,
  HubAlreadyRunningError,
  hubLockPath,
  OPT_OUT_ENV,
  type InstanceLock,
} from "@/lib/instanceLock";

// SINGLE-INSTANCE-01 (#194) and -02 (#196). A side-effect module: index.ts
// imports it FIRST, so ES module evaluation order runs it before "@/app"
// and every other import that opens the database. A refused boot exits
// here, non-zero, before anything touches hub.db.
// DATA-LOCATION-01a: a record that cannot be read or understood never falls
// back to the default folder, which could start an empty household.
if (bootLocations.error) {
  console.error(`[fatal] Refusing to start: ${bootLocations.error}. Restore or fix that file, then start MaiPai again.`);
  process.exit(1);
}
if (bootLocations.foreignRoot !== undefined) {
  console.warn(`[warn] the data location record belongs to another install (${bootLocations.foreignRoot}); using ${dataDir}.`);
}

try {
  assertDataDirPlacement(dataDir, { explicit: classSource("records") !== "default", repoRoot });
} catch (err) {
  if (!(err instanceof DataDirPlacementError)) throw err;
  console.error(`[fatal] ${err.message}`);
  process.exit(1);
}

const noLock: InstanceLock = {
  path: "",
  info: { pid: process.pid, startedAt: Date.now(), port: 0, dataDir, cwd: process.cwd() },
  setPort() {},
  release() {},
};

export const instanceLock: InstanceLock = (() => {
  // The one opt-out: tests and the gate's throwaway hubs (own data
  // directory, own port). Production boot never sets it.
  if (process.env[OPT_OUT_ENV] === "1") {
    // Loud on purpose: if this leaks into a real hub's environment, the
    // one-hub rule is off and the log must say so.
    console.error(`[warn] ${OPT_OUT_ENV}=1: the one-hub-per-machine lock is disabled (test-only).`);
    return noLock;
  }
  try {
    assertNoLegacyDataDirLock(dataDir);
    const configuredPort = Number(process.env.PORT ?? 8787);
    return acquireInstanceLock(hubLockPath(), { port: configuredPort > 0 ? configuredPort : 8787, dataDir });
  } catch (err) {
    if (!(err instanceof HubAlreadyRunningError)) throw err;
    console.error(`[fatal] ${err.message}`);
    process.exit(1);
  }
})();

// Clean exit, SIGINT and SIGTERM all release. index.ts's own signal
// handlers end in process.exit(0), which fires this "exit" listener; a
// hard kill (SIGKILL, power loss) leaves a stale lock that the next boot
// reclaims by checking the pid.
process.on("exit", () => instanceLock.release());

// DATA-LOCATION-02c: a move from Settings that is not proven yet runs, is
// recovered, counted or rolled back in a database-free child, before the
// marker check and before anything opens a database. Synchronous for the same
// reason as hold mode below. Exit 75 means the class paths changed, so this
// process (whose paths were read at import) must not go on.
if (bootLocations.record?.move?.steps.some((step) => step.state !== "healthy")) {
  const moving = Bun.spawnSync([process.execPath, join(import.meta.dir, "moveMode.ts")], {
    env: { ...process.env, MAIPAI_HOLD_REPO_ROOT: repoRoot },
    stdio: ["inherit", "inherit", "inherit"],
  });
  // Killed by a signal (no exit code): start again, and the next boot's
  // recovery abandons whatever had not switched.
  if (moving.exitCode === null) process.exit(75);
  if (moving.exitCode !== 0) process.exit(moving.exitCode);
  // The child may have counted this boot or cleared steps: read its record so
  // a later write here (adoption, markers) starts from it.
  bootLocations.record = readDataLocation(bootLocations.recordPath);
}

// DATA-LOCATION-01a: the marker check for every class, then markers or
// adoption. After the lock, so only the one hub ever writes them.
initNewClasses(bootLocations);
const refused = checkClasses(bootLocations);
if (refused) {
  // DATA-LOCATION-01b: a recorded household waits for its drive (hold mode)
  // instead of exiting. It runs as a child and this wait is synchronous:
  // a top-level await here would let "@/app" open the database meanwhile.
  if (!bootLocations.record) {
    console.error(`[fatal] ${refused}`);
    process.exit(1);
  }
  console.error(`[warn] ${refused} Waiting for it.`);
  const hold = Bun.spawnSync([process.execPath, join(import.meta.dir, "holdMode.ts")], {
    env: { ...process.env, MAIPAI_HOLD_REPO_ROOT: repoRoot },
    stdio: ["inherit", "inherit", "inherit"],
  });
  process.exit(hold.exitCode ?? 1);
}
markEnvFolders(bootLocations);
adoptHousehold(bootLocations);
