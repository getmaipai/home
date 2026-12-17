// DATA-LOCATION-01e: the running hub's watch over its data classes, checked
// against a real location record and real folders under a temp dir (the same
// shape tests/holdMode.test.ts uses), with the issue rows read back through
// lib/issues.ts's own listIssues().
import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { checkFolderMarker, classGeneration, resolveClassLocation, readDataLocation, writeDataLocation, writeFolderMarker } from "@maipai/core/src/dataLocation";
import { DATA_CLASSES } from "@/lib/dataClasses";
import { resolveLocations } from "@/lib/dataRecord";
import { missingClasses } from "@/lib/holdMode";
import { STORAGE_CLASS_ISSUE_SOURCE, checkStorageOnce, startStorageWatch } from "@/lib/storageWatch";
import { listIssues } from "@/lib/issues";
import { resetDb } from "./reset-db";
import { TestClient } from "./client";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { notificationDeliveries } from "@/db/schema";

const HOUSEHOLD = "01J9ZZZZZZZZZZZZZZZZZZZZZZ";
const dirs: string[] = [];

afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

beforeEach(() => {
  resetDb();
});

interface Checkout {
  base: string;
  repo: string;
  data: string;
  record: string;
}

/** A checkout that owns its location record: every class folder exists and
 * carries its marker, so nothing is missing until a test removes one. */
function checkout(): Checkout {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "maipai-watch-")));
  dirs.push(base);
  const repo = join(base, "repo");
  const data = join(repo, "data");
  const record = join(base, "account", "data-location.json");
  mkdirSync(data, { recursive: true });
  for (const cls of DATA_CLASSES) {
    const root = cls.default.base === "root" ? data : dirname(data);
    const folder = join(root, ...cls.default.subpath.split("/"));
    mkdirSync(folder, { recursive: true });
    writeFolderMarker(folder, { product: "home", class: cls.id, householdFolderId: HOUSEHOLD, generation: 1 });
  }
  writeDataLocation(record, {
    schema: 2,
    productRoot: repo,
    householdFolderId: HOUSEHOLD,
    root: { path: data },
    classes: Object.fromEntries(DATA_CLASSES.map((cls) => [cls.id, { path: null, generation: 1 }])),
    writtenAt: new Date().toISOString(),
    writtenBy: "init" as const,
    move: null,
  }, { knownClassIds: DATA_CLASSES.map((cls) => cls.id) });
  return { base, repo, data, record };
}

function locations(c: Checkout) {
  return resolveLocations({ env: { MAIPAI_DATA_LOCATION_PATH: c.record }, repoRoot: c.repo });
}

/** The folder a class resolves to right now, which is also what makes it missing when removed. */
function folderFor(c: Checkout, id: string): string {
  return resolveClassLocation(DATA_CLASSES.find((cls) => cls.id === id)!, locations(c)).path;
}

const repairNotices = () => db.select().from(notificationDeliveries).where(eq(notificationDeliveries.typeId, "repairs.new")).all().length;

function exitSpy(): { codes: number[]; exit: (code: number) => void } {
  const codes: number[] = [];
  return { codes, exit: (code: number) => { codes.push(code); } };
}

describe("the storage watch", () => {
  test("a missing models folder raises a warning item naming the drive", async () => {
    const c = checkout();
    const record = readDataLocation(c.record)!;
    record.classes.models!.volume = { id: "VOL-MODELS", label: "Vault", relativePath: "" };
    writeDataLocation(c.record, record, { knownClassIds: DATA_CLASSES.map((cls) => cls.id) });
    rmSync(folderFor(c, "models"), { recursive: true, force: true });

    await checkStorageOnce({ missing: () => missingClasses(locations(c)), exit: exitSpy().exit });

    const item = listIssues().find((row) => row.source === STORAGE_CLASS_ISSUE_SOURCE && row.key === "models");
    expect(item).toBeDefined();
    expect(item!.severity).toBe("warning");
    expect(item!.title).toBe("MaiPai can't find its storage drive");
    expect(item!.detail).toContain(DATA_CLASSES.find((cls) => cls.id === "models")!.title);
    expect(item!.detail).toContain("Vault");
    expect(item!.detail.toLowerCase()).toContain("plug the drive in");
  });

  test("a missing projects folder raises an error item naming the folder path", async () => {
    const c = checkout();
    const folder = folderFor(c, "projects");
    rmSync(folder, { recursive: true, force: true });

    await checkStorageOnce({ missing: () => missingClasses(locations(c)), exit: exitSpy().exit });

    const item = listIssues().find((row) => row.source === STORAGE_CLASS_ISSUE_SOURCE && row.key === "projects");
    expect(item).toBeDefined();
    expect(item!.severity).toBe("error");
    expect(item!.detail).toContain(DATA_CLASSES.find((cls) => cls.id === "projects")!.title);
    expect(item!.detail).toContain(folder);
  });

  test("an item is resolved once its folder is back", async () => {
    const c = checkout();
    const folder = folderFor(c, "logs");
    rmSync(folder, { recursive: true, force: true });
    const deps = { missing: () => missingClasses(locations(c)), exit: exitSpy().exit };

    await checkStorageOnce(deps);
    expect(listIssues().some((row) => row.source === STORAGE_CLASS_ISSUE_SOURCE && row.key === "logs")).toBe(true);

    mkdirSync(folder, { recursive: true });
    writeFolderMarker(folder, { product: "home", class: "logs", householdFolderId: HOUSEHOLD, generation: 1 });
    await checkStorageOnce(deps);

    const open = listIssues().filter((row) => row.source === STORAGE_CLASS_ISSUE_SOURCE);
    expect(open.some((row) => row.key === "logs")).toBe(false);
    const history = listIssues({ includeResolved: true }).find((row) => row.source === STORAGE_CLASS_ISSUE_SOURCE && row.key === "logs");
    expect(history?.resolved_at).not.toBeNull();
  });

  test("a missing records class asks for the restart and raises nothing", async () => {
    const c = checkout();
    rmSync(folderFor(c, "records"), { recursive: true, force: true });
    const spy = exitSpy();

    await checkStorageOnce({ missing: () => missingClasses(locations(c)), exit: spy.exit });

    expect(spy.codes).toEqual([75]);
    expect(listIssues({ includeResolved: true })).toHaveLength(0);
  });

  test("the watch stays quiet while there is no location record", () => {
    const empty = mkdtempSync(join(tmpdir(), "maipai-watch-empty-"));
    dirs.push(empty);
    const bare = resolveLocations({ env: {}, repoRoot: join(empty, "nowhere") });
    expect(bare.record).toBeNull();
    // Nothing to compare against, so no timer and no work: this only has to
    // not throw, and the handle stays unref'd so a test run still ends.
    startStorageWatch(bare, 60_000);
  });

  test("the marker check agrees with what the watch reports", () => {
    const c = checkout();
    const loc = locations(c);
    expect(loc.record).not.toBeNull();
    const logs = folderFor(c, "logs");
    expect(checkFolderMarker(logs, { class: "logs", householdFolderId: HOUSEHOLD, generation: classGeneration(loc.record!, "logs") }).ok).toBe(true);
    expect(missingClasses(loc)).toHaveLength(0);
  });

  test("several classes on one missing disk send one notification", async () => {
    await new TestClient().post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
    const entry = (id: string) => ({ id, title: id, path: `/Volumes/Big/${id}`, label: "Big", holds: false });
    const before = repairNotices();
    await checkStorageOnce({ missing: () => [entry("people-files")], exit: exitSpy().exit });
    const single = repairNotices() - before;
    expect(single).toBeGreaterThan(0);
    resetDb();
    await new TestClient().post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
    const start = repairNotices();
    await checkStorageOnce({ missing: () => [entry("people-files"), entry("projects"), entry("backups")], exit: exitSpy().exit });
    expect(repairNotices() - start).toBe(single);
  });
});