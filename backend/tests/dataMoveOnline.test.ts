// DATA-LOCATION-02d: online moves. A class declared `online` or `empty`, whose
// users Home has registered, moves with the hub up: only its users pause, they
// resume on the folder the record names afterwards, a `refetch` class can
// start empty and download again (the old files kept until deleted), a move
// within one volume is a rename, and a kill at any point is put right by the
// next boot. Every household is built under its own temp folder; the tests
// that need the hub's own paths to follow a switch swap that household into
// lib/paths.ts's bootLocations and put the real one back afterwards.
import { afterAll, afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createHash } from "node:crypto";
import { checkFolderMarker, readDataLocation, readFolderMarker, writeDataLocation, writeFolderMarker, type DataLocation } from "@maipai/core/src/dataLocation";
import { DATA_CLASSES } from "@/lib/dataClasses";
import { locateClass, resolveLocations, type BootLocations } from "@/lib/dataRecord";
import { deleteOldCopy, runMove, type MoveFaultPoint, type OnlineUsers } from "@/lib/dataMove";
import { runMoveMode } from "@/lib/moveMode";
import { __setMoveControlForTests, onlineMoveSettled, preflightFromSettings } from "@/lib/moveControl";
import { readMovePlan } from "@/lib/movePlan";
import { __resetClassUsersForTests, isMoving, pauseClass, registerClassUsers, resumeClass } from "@/lib/moveUsers";
import { ClassUnavailableError, makeDir } from "@/lib/classFolders";
import { bootLocations, classDir, modelsDir, refreshClassPaths } from "@/lib/paths";
import { listBackups, runBackupAndMirror } from "@/lib/backup";
import { robotAssetPath, ROBOT_ASSETS } from "@/lib/robotAssets";
import { TestClient } from "./client";
import { resetDb } from "./reset-db";

const HOUSEHOLD = "01J9ZZZZZZZZZZZZZZZZZZZZZZ";
const dirs: string[] = [];
afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});
beforeEach(() => resetDb());
afterEach(() => {
  __setMoveControlForTests(null);
  __resetClassUsersForTests();
});

/** Every pair of folders counts as two drives, so the move copies. */
const acrossDrives = { sameVolume: () => false };

function household(name: string) {
  const root = mkdtempSync(join(tmpdir(), `move-online-${name}-`));
  dirs.push(root);
  const repo = join(root, "repo");
  const data = join(repo, "data");
  const drive = join(root, "drive");
  const recordPath = join(root, "account", "data-location.json");
  mkdirSync(drive, { recursive: true });
  for (const cls of DATA_CLASSES) {
    const folder = join(cls.default.base === "root" ? data : repo, ...cls.default.subpath.split("/"));
    mkdirSync(folder, { recursive: true });
    writeFolderMarker(folder, { product: "home", class: cls.id, householdFolderId: HOUSEHOLD, generation: 1 });
  }
  writeFileSync(join(data, "hub.db"), "records");
  writeDataLocation(recordPath, {
    schema: 2,
    productRoot: repo,
    householdFolderId: HOUSEHOLD,
    root: { path: data },
    classes: Object.fromEntries(DATA_CLASSES.map((cls) => [cls.id, { path: null, generation: 1 }])),
    writtenAt: new Date().toISOString(),
    writtenBy: "init",
    move: null,
  });
  const env = { MAIPAI_DATA_LOCATION_PATH: recordPath };
  const locations = resolveLocations({ env, repoRoot: repo });
  return { root, repo, data, drive, recordPath, env, locations };
}
type Household = ReturnType<typeof household>;

const reload = (h: Household): BootLocations => resolveLocations({ env: h.env, repoRoot: h.repo });
const recordOf = (h: Household): DataLocation => readDataLocation(h.recordPath)!;
const folderOf = (h: Household, classId: string) => locateClass(reload(h), classId).path;

function seed(folder: string, files: Record<string, string>): void {
  for (const [name, body] of Object.entries(files)) {
    const full = join(folder, name);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, body);
  }
}

/** Every file under `dir` (the marker left out) as relative path -> sha256. */
function tree(dir: string): Record<string, string> {
  const found: Record<string, string> = {};
  const walk = (folder: string): void => {
    for (const name of readdirSync(folder)) {
      const full = join(folder, name);
      if (name === "maipai-folder.json") continue;
      if (statSync(full).isDirectory()) walk(full);
      else found[full.slice(dir.length + 1)] = createHash("sha256").update(readFileSync(full)).digest("hex");
    }
  };
  walk(dir);
  return found;
}

/** Folders under `root` whose marker says they are a live folder of `classId`. */
function liveFolders(root: string, classId: string): string[] {
  const live: string[] = [];
  const scan = (folder: string): void => {
    if (!existsSync(folder)) return;
    for (const name of readdirSync(folder)) {
      const full = join(folder, name);
      if (!statSync(full).isDirectory()) continue;
      const marker = readFolderMarker(full);
      if (marker?.class === classId && !marker.retired) live.push(full);
      scan(full);
    }
  };
  scan(root);
  return live;
}

/** Records each pause and resume, with where the record put the class then. */
function recorder(h: Household) {
  const events: string[] = [];
  const users: OnlineUsers = {
    pause: async (classId) => {
      events.push(`pause ${classId} at ${folderOf(h, classId)}`);
    },
    resume: async (classId, how) => {
      events.push(`resume ${classId} at ${folderOf(h, classId)}${how.refetch ? " refetch" : ""}`);
    },
  };
  return { events, users };
}

describe("one class of each kind moves with the hub up", () => {
  test("copy (models to another drive): only models pauses, resumes on the new folder, the old copy is kept and the step is healthy", async () => {
    const h = household("copy");
    const models = folderOf(h, "models");
    seed(models, { "chat.gguf": "weights".repeat(2000), "robot-assets/face.onnx": "face" });
    const before = tree(models);
    const to = join(h.drive, "models");
    const { events, users } = recorder(h);
    const result = await runMove({ locations: h.locations, moves: [{ classId: "models", to }], online: users, ...acrossDrives });
    expect(result.steps[0]!.mode).toBe("copy");
    expect(events).toEqual([`pause models at ${models}`, `resume models at ${to}`]);
    expect(tree(to)).toEqual(before);
    expect(tree(models)).toEqual(before);
    expect(readFolderMarker(models)?.retired?.movedTo).toBe(to);
    expect(recordOf(h).move!.steps[0]!.state).toBe("healthy");
    expect(liveFolders(h.root, "models")).toEqual([to]);
  });

  test("rename (one volume): one directory rename, nothing left behind, healthy", async () => {
    const h = household("rename");
    const logs = folderOf(h, "logs");
    seed(logs, { "hub.log": "a line\n" });
    const inode = statSync(join(logs, "hub.log")).ino;
    const to = join(h.drive, "logs");
    const { events, users } = recorder(h);
    const result = await runMove({ locations: h.locations, moves: [{ classId: "logs", to }], online: users, sameVolume: () => true });
    expect(result.steps[0]!.mode).toBe("rename");
    expect(existsSync(logs)).toBe(false);
    expect(statSync(join(to, "hub.log")).ino).toBe(inode);
    expect(events).toEqual([`pause logs at ${logs}`, `resume logs at ${to}`]);
    expect(recordOf(h).move!.steps[0]!.state).toBe("healthy");
  });

  test("empty (favicons): the new folder starts empty with its marker; the old one is retired, not deleted", async () => {
    const h = household("empty");
    const favicons = folderOf(h, "favicons");
    seed(favicons, { "example.com.png": "icon" });
    const to = join(h.drive, "favicons");
    const { users } = recorder(h);
    const result = await runMove({ locations: h.locations, moves: [{ classId: "favicons", to }], online: users, ...acrossDrives });
    expect(result.steps[0]!.mode).toBe("empty");
    expect(tree(to)).toEqual({});
    expect(checkFolderMarker(to, { class: "favicons", householdFolderId: HOUSEHOLD, generation: 2 }).ok).toBe(true);
    expect(existsSync(join(favicons, "example.com.png"))).toBe(true);
    expect(readFolderMarker(favicons)?.retired).toBeTruthy();
  });

  test("download again (reference): the new folder starts empty, the download starts after the switch, the old archives stay until deleted", async () => {
    const h = household("refetch");
    const reference = folderOf(h, "reference");
    seed(reference, { "wikipedia_en_all_maxi.zim": "archive".repeat(1000), ".reference-jobs.json": "{}" });
    const archives = tree(reference);
    const to = join(h.drive, "reference");
    const { events, users } = recorder(h);
    const result = await runMove({ locations: h.locations, moves: [{ classId: "reference", to, refetch: true }], online: users, ...acrossDrives });
    expect(result.steps[0]!.mode).toBe("refetch");
    expect(recordOf(h).move!.steps[0]!.mode).toBe("refetch");
    expect(events).toEqual([`pause reference at ${reference}`, `resume reference at ${to} refetch`]);
    expect(tree(to)).toEqual({});
    expect(tree(reference)).toEqual(archives);
    // Kept until the person deletes it; then only that retired folder goes.
    const moveId = recordOf(h).move!.id;
    const removed = deleteOldCopy({ locations: reload(h), moveId, classId: "reference" });
    expect(removed.reason).toBeUndefined();
    expect(existsSync(reference)).toBe(false);
    expect(existsSync(to)).toBe(true);
  });

  test("download again is refused for a class that cannot download again", async () => {
    const h = household("no-refetch");
    const { users } = recorder(h);
    await expect(runMove({ locations: h.locations, moves: [{ classId: "logs", to: join(h.drive, "logs"), refetch: true }], online: users, ...acrossDrives })).rejects.toThrow("cannot be downloaded again");
    expect(recordOf(h).move).toBeNull();
  });

  test("a copy that fails resumes the users on the old folder, deletes only this move's staging, and changes nothing", async () => {
    const h = household("fails");
    const models = folderOf(h, "models");
    seed(models, { "chat.gguf": "weights" });
    symlinkSync("/etc/hosts", join(models, "outside-link"));
    const before = readdirSync(models).sort();
    const { events, users } = recorder(h);
    await expect(runMove({ locations: h.locations, moves: [{ classId: "models", to: join(h.drive, "models") }], online: users, ...acrossDrives })).rejects.toThrow();
    expect(events).toEqual([`pause models at ${models}`, `resume models at ${models}`]);
    expect(recordOf(h).move).toBeNull();
    expect(readdirSync(models).sort()).toEqual(before);
    expect(readdirSync(h.drive).filter((name) => name.startsWith(".maipai-move-"))).toEqual([]);
    expect(liveFolders(h.root, "models")).toEqual([models]);
  });
});

describe("a kill at every point of an online move, then the next boot", () => {
  const points: MoveFaultPoint[] = ["planned", "copying", "copied", "staged", "placed", "verified", "switched", "retired"];
  const committed = new Set<MoveFaultPoint>(["switched", "retired"]);

  for (const mode of ["copy", "rename", "refetch"] as const) {
    test(`${mode}: the boot leaves one live folder matching the record, no staging, and no step waiting`, async () => {
      for (const point of points) {
        const h = household(`kill-${mode}-${point}`);
        const reference = folderOf(h, "reference");
        seed(reference, { "books.zim": "pages".repeat(500) });
        const before = tree(reference);
        const to = join(h.drive, "reference");
        const { events, users } = recorder(h);
        let killed = false;
        try {
          await runMove({
            locations: h.locations,
            moves: [{ classId: "reference", to, ...(mode === "refetch" ? { refetch: true } : {}) }],
            online: users,
            sameVolume: () => mode === "rename",
            fault: (hit) => {
              if (hit === point) throw new Error(`killed at ${point}`);
            },
          });
        } catch {
          killed = true;
        }
        // A rename has no staging marker and nothing to retire.
        if (!killed) continue;
        // A kill runs no clean-up: the users are not resumed by this process.
        expect(events.filter((e) => e.startsWith("resume")), `${mode} ${point}`).toEqual([]);

        // The next boot: the boot guard's move-mode child, then a second boot.
        expect(await runMoveMode(reload(h)), `${mode} ${point}`).toBe(0);
        expect(await runMoveMode(reload(h)), `${mode} ${point}`).toBe(0);
        const expected = committed.has(point) ? to : reference;
        expect(folderOf(h, "reference"), `${mode} ${point}`).toBe(expected);
        expect(liveFolders(h.root, "reference"), `${mode} ${point}`).toEqual([expected]);
        expect((recordOf(h).move?.steps ?? []).filter((step) => step.state !== "healthy"), `${mode} ${point}`).toEqual([]);
        expect(readdirSync(h.drive).filter((name) => name.startsWith(".maipai-move-")), `${mode} ${point}`).toEqual([]);
        // Nothing is lost: the live folder holds every archive, or (download
        // again, switched) starts empty while the old archives stay retired.
        if (mode === "refetch" && committed.has(point)) {
          expect(tree(to)).toEqual({});
          expect(tree(reference)).toEqual(before);
        } else expect(tree(expected), `${mode} ${point}`).toEqual(before);
      }
    });
  }
});

describe("the running hub's online move", () => {
  let saved: Pick<BootLocations, "env" | "envDataDir" | "recordPath" | "record" | "repoRoot" | "defaultRoot">;
  beforeEach(() => {
    saved = { env: bootLocations.env, envDataDir: bootLocations.envDataDir, recordPath: bootLocations.recordPath, record: bootLocations.record, repoRoot: bootLocations.repoRoot, defaultRoot: bootLocations.defaultRoot };
  });
  afterEach(() => {
    Object.assign(bootLocations, saved);
    refreshClassPaths();
  });

  /** Puts the household where lib/paths.ts reads every class folder. */
  function useHousehold(h: Household): void {
    Object.assign(bootLocations, { env: h.env, envDataDir: undefined, recordPath: h.recordPath, record: h.locations.record, repoRoot: h.repo, defaultRoot: h.data });
    refreshClassPaths();
  }

  function control(extra: Record<string, unknown> = {}) {
    const calls = { backups: 0, stops: 0 };
    __setMoveControlForTests({
      locations: bootLocations,
      supervised: () => false,
      busy: () => ["the whole-hub idle check ran"],
      backup: async () => {
        calls.backups += 1;
        return { filename: "backup-test.db.enc", createdAt: new Date().toISOString() };
      },
      stop: () => void (calls.stops += 1),
      latestBackupAt: () => null,
      seams: { freeBytes: () => 1e15, ...acrossDrives },
      ...extra,
    });
    return calls;
  }

  async function owner(): Promise<TestClient> {
    const client = new TestClient();
    expect((await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" })).status).toBeLessThan(300);
    return client;
  }

  test("a models move keeps sign-in answering throughout, needs no backup or restart, and Home's model paths follow the new folder", async () => {
    const h = household("models-live");
    useHousehold(h);
    seed(classDir("models"), { "search-assist/head.bin": "w".repeat(200_000), "robot-assets/face.onnx": "face" });
    let paused = false;
    let whilePaused = 0;
    registerClassUsers("models", {
      pause: async () => {
        paused = true;
        // Sign-in answers while the models folder is paused.
        whilePaused = (await new TestClient().get("/api/auth/locale")).status;
      },
      resume: () => void (paused = false),
    });
    const calls = control();
    const client = await owner();
    const to = join(h.drive, "models");

    const preflight = (await (await client.post("/api/storage/move/preflight", { moves: [{ classId: "models", to }] })).json()) as { ok: boolean; online: boolean; problems: string[] };
    // Not supervised and the whole hub busy: neither matters to an online move.
    expect(preflight).toMatchObject({ ok: true, online: true, problems: [] });

    const start = await client.post("/api/storage/move", { moves: [{ classId: "models", to }] });
    expect(start.status).toBe(202);
    expect(((await start.json()) as { online: boolean; backup: unknown }).online).toBe(true);
    const signIn: number[] = [];
    const settled = onlineMoveSettled();
    let done = false;
    void settled.then(() => (done = true));
    while (!done) {
      signIn.push((await new TestClient().get("/api/auth/locale")).status);
    }
    await settled;
    signIn.push((await new TestClient().get("/api/auth/locale")).status);
    expect(signIn.length).toBeGreaterThan(1);
    expect(signIn.every((status) => status === 200)).toBe(true);
    expect(whilePaused).toBe(200);
    expect(paused).toBe(false);
    expect(calls).toEqual({ backups: 0, stops: 0 });
    // The live bindings: what chat-side code joins under models now reads the new folder.
    expect(modelsDir).toBe(to);
    expect(robotAssetPath(ROBOT_ASSETS[0]!.id).startsWith(to)).toBe(true);
    const status = (await (await client.get("/api/storage/move")).json()) as { move: { steps: Array<{ state: string }> }; plan: { state: string } };
    expect(status.move.steps.map((step) => step.state)).toEqual(["healthy"]);
    expect(status.plan.state).toBe("proved");
  });

  test("a backups move keeps every archive, lists them from the new folder, and refuses a backup while it moves", async () => {
    const h = household("backups-live");
    useHousehold(h);
    const old = classDir("backups");
    const names = ["backup-2026-12-01T00-00-00-000Z-aaaaaaaa.db.enc", "backup-2026-12-08T00-00-00-000Z-bbbbbbbb.db.enc", "backup-2026-12-15T00-00-00-000Z-cccccccc.db.enc"];
    seed(old, Object.fromEntries(names.map((name, i) => [name, `archive ${i}`.repeat(100)])));
    const archives = tree(old);
    let duringMove: unknown = null;
    registerClassUsers("backups", {
      pause: async () => {
        duringMove = await runBackupAndMirror().then(() => "a backup ran", (err: unknown) => err);
      },
      resume: () => {},
    });
    control();
    await owner();
    const to = join(h.drive, "backups");
    expect(preflightFromSettings([{ classId: "backups", to }])).toMatchObject({ ok: true, online: true });
    const { startMove } = await import("@/lib/moveControl");
    expect((await startMove([{ classId: "backups", to }])).ok).toBe(true);
    await onlineMoveSettled();
    expect(duringMove).toBeInstanceOf(ClassUnavailableError);
    expect((duringMove as ClassUnavailableError).code).toBe("class-moving");
    expect(tree(to)).toEqual(archives);
    expect(listBackups().map((b) => b.filename).sort()).toEqual(names);
    expect(readFolderMarker(old)?.retired?.movedTo).toBe(to);
  });

  test("a write into a paused class answers that it is moving, and works again after", async () => {
    const h = household("write-paused");
    useHousehold(h);
    registerClassUsers("received-backups", { pause: () => {}, resume: () => {} });
    const device = join(classDir("received-backups"), "device-1");
    await pauseClass("received-backups");
    expect(isMoving("received-backups")).toBe(true);
    expect(() => makeDir(device, { recursive: true })).toThrow("moving");
    await resumeClass("received-backups");
    makeDir(device, { recursive: true });
    expect(existsSync(device)).toBe(true);
  });

  test("an offline class in the move, or a class with no registered users, sends the move down the offline path", () => {
    const h = household("offline-path");
    useHousehold(h);
    registerClassUsers("models", { pause: () => {}, resume: () => {} });
    control({ supervised: () => true, busy: () => [] });
    expect(preflightFromSettings([{ classId: "models", to: join(h.drive, "models") }]).online).toBe(true);
    expect(preflightFromSettings([{ classId: "models", to: join(h.drive, "models") }, { classId: "people-files", to: join(h.drive, "people") }]).online).toBe(false);
    expect(preflightFromSettings([{ classId: "cache", to: join(h.drive, "cache") }]).online).toBe(false);
    expect(readMovePlan(h.recordPath)).toBeNull();
  });
});
