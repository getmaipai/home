// DATA-LOCATION-02c: a move from Settings, across real boots. The boot guard
// runs as a second process from a copy of the source in a temp checkout, so
// every folder, record and lock is a throwaway one. Each test plays the steps
// the running hub does before it stops (the record's planned steps and the
// plan note), then boots and checks what the move-mode child did.
import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readDataLocation, readFolderMarker, writeDataLocation, writeFolderMarker, type DataLocation } from "@maipai/core/src/dataLocation";
import { DATA_CLASSES } from "@/lib/dataClasses";
import { markMoveHealthy, planMove } from "@/lib/dataMove";
import { resolveLocations } from "@/lib/dataRecord";
import { moveResponse } from "@/lib/moveMode";
import { readMovePlan, writeMovePlan, type MovePlan } from "@/lib/movePlan";
import { OPT_OUT_ENV } from "@/lib/instanceLock";

const HOUSEHOLD = "01J9ZZZZZZZZZZZZZZZZZZZZZZ";
const LIB = ["bootGuard", "paths", "instanceLock", "dataRecord", "dataClasses", "holdMode", "holdServer", "moveMode", "movePlan", "dataMove", "classFolders", "folderAccess", "moveUsers"];
const dirs: string[] = [];
const children: Array<ReturnType<typeof Bun.spawn>> = [];
afterEach(async () => {
  for (const child of children.splice(0)) {
    child.kill("SIGKILL");
    await child.exited;
  }
});
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

function checkout() {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "maipai-moveboot-")));
  dirs.push(base);
  const repo = join(base, "repo");
  const backend = join(repo, "backend");
  mkdirSync(join(backend, "src", "lib"), { recursive: true });
  const source = join(import.meta.dir, "..");
  for (const name of LIB) copyFileSync(join(source, "src", "lib", `${name}.ts`), join(backend, "src", "lib", `${name}.ts`));
  copyFileSync(join(source, "tsconfig.json"), join(backend, "tsconfig.json"));
  symlinkSync(join(source, "node_modules"), join(backend, "node_modules"), "dir");
  const c = { base, repo, backend, data: join(repo, "data"), record: join(base, "account", "data-location.json"), drive: join(base, "drive") };
  for (const cls of DATA_CLASSES) {
    const root = cls.default.base === "root" ? c.data : c.repo;
    const folder = join(root, ...cls.default.subpath.split("/"));
    mkdirSync(folder, { recursive: true });
    writeFolderMarker(folder, { product: "home", class: cls.id, householdFolderId: HOUSEHOLD, generation: 1 });
  }
  const db = new Database(join(c.data, "hub.db"), { create: true });
  db.run("CREATE TABLE people (name text)");
  db.run("INSERT INTO people VALUES ('sage')");
  db.close();
  writeFileSync(join(c.data, "people", "photo.jpg"), "a photo");
  mkdirSync(c.drive);
  writeDataLocation(c.record, {
    schema: 2,
    productRoot: repo,
    householdFolderId: HOUSEHOLD,
    root: { path: c.data },
    classes: Object.fromEntries(DATA_CLASSES.map((cls) => [cls.id, { path: null, generation: 1 }])),
    writtenAt: new Date().toISOString(),
    writtenBy: "init",
    move: null,
  });
  return c;
}
type Checkout = ReturnType<typeof checkout>;

function locationsOf(c: Checkout) {
  return resolveLocations({ env: { MAIPAI_DATA_LOCATION_PATH: c.record }, repoRoot: c.repo });
}

function recordOf(c: Checkout): DataLocation {
  return readDataLocation(c.record)!;
}

/** What the running hub writes before it stops: the planned steps, then the
 * plan note in `state` (`ready` once the database is closed). */
function plan(c: Checkout, moves: Array<{ classId: string; to: string }>, state: MovePlan["state"]): string {
  const moveId = planMove({ locations: locationsOf(c), moves, freeBytes: () => 1e15 });
  const now = new Date().toISOString();
  writeMovePlan(c.record, { moveId, state, requests: moves, requestedAt: now, updatedAt: now, backup: { filename: "backup-test.maipai", createdAt: now } });
  return moveId;
}

function freePort(): number {
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response() });
  const port = server.port!;
  server.stop(true);
  return port;
}

async function boot(c: Checkout, extra: Record<string, string> = {}) {
  const env: Record<string, string | undefined> = { ...process.env };
  delete env.MAIPAI_DATA_DIR;
  delete env.MAIPAI_BACKUP_DIR;
  delete env[OPT_OUT_ENV];
  Object.assign(env, { MAIPAI_DATA_LOCATION_PATH: c.record, MAIPAI_HUB_LOCK_PATH: join(c.base, "account", "hub.lock"), PORT: String(freePort()), NODE_ENV: "test" }, extra);
  writeFileSync(join(c.backend, "boot.ts"), `import "@/lib/bootGuard"; import { classDir } from "@/lib/paths"; console.log("APP RAN " + classDir("records"));`);
  const child = Bun.spawn([process.execPath, "boot.ts"], { cwd: c.backend, env: env as Record<string, string>, stdout: "pipe", stderr: "pipe" });
  children.push(child);
  const [out, err, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
  return { code, out, err, ran: out.match(/APP RAN (.*)/)?.[1] ?? null };
}

function people(folder: string): unknown {
  const db = new Database(join(folder, "hub.db"), { readonly: true });
  const rows = db.query("SELECT name FROM people").all();
  db.close();
  return rows;
}

describe("a move from Settings across boots", () => {
  test("a ready plan moves the records on the next boot, exits 75, and the hub then starts on the new folder", async () => {
    const c = checkout();
    const to = join(c.drive, "records");
    const moveId = plan(c, [{ classId: "records", to }], "ready");
    const moved = await boot(c);
    expect(moved.code).toBe(75);
    expect(moved.ran).toBeNull();
    const record = recordOf(c);
    expect(record.classes.records).toMatchObject({ path: to, generation: 2 });
    expect(record.move!.steps[0]).toMatchObject({ class: "records", state: "switched" });
    expect(people(to)).toEqual([{ name: "sage" }]);
    // Only the records class's own files went; the other classes stayed.
    expect(existsSync(join(to, "people"))).toBe(false);
    expect(readFolderMarker(c.data)!.retired!.moveId).toBe(moveId);
    expect(readMovePlan(c.record)!.state).toBe("switched");

    const first = await boot(c);
    expect(first.code).toBe(0);
    expect(first.ran).toBe(to);
    expect(recordOf(c).move!.bootAttempts).toBe(1);

    // The proof on that boot passes: the step is healthy and later boots no
    // longer count anything.
    expect(markMoveHealthy(locationsOf(c), moveId)).toEqual(["records"]);
    const later = await boot(c);
    expect(later.ran).toBe(to);
    expect(recordOf(c).move!.steps[0]!.state).toBe("healthy");
    expect(recordOf(c).move!.bootAttempts).toBe(0);
  }, 30_000);

  test("two boots without proof roll back: the third boot puts every class on its old folder and nothing is lost", async () => {
    const c = checkout();
    const toRecords = join(c.drive, "records");
    const toPeople = join(c.drive, "people-files");
    const moveId = plan(c, [{ classId: "records", to: toRecords }, { classId: "people-files", to: toPeople }], "ready");
    expect((await boot(c)).code).toBe(75);
    expect(recordOf(c).classes["people-files"]!.path).toBe(toPeople);
    expect((await boot(c)).code).toBe(0);
    expect((await boot(c)).code).toBe(0);
    expect(recordOf(c).move!.bootAttempts).toBe(2);

    const third = await boot(c);
    expect(third.code).toBe(75);
    const record = recordOf(c);
    expect(record.move).toBeNull();
    expect(record.classes.records).toEqual({ path: null, generation: 1 });
    expect(record.classes["people-files"]).toEqual({ path: null, generation: 1 });
    expect(readFolderMarker(c.data)!.retired).toBeUndefined();
    expect(readFolderMarker(c.data)!.generation).toBe(1);
    expect(readFolderMarker(toRecords)!.retired!.moveId).toBe(moveId);
    // people-files was a same-volume rename, so it was renamed back.
    expect(readFileSync(join(c.data, "people", "photo.jpg"), "utf8")).toBe("a photo");
    expect(existsSync(toPeople)).toBe(false);
    expect(people(c.data)).toEqual([{ name: "sage" }]);
    expect(readMovePlan(c.record)!.state).toBe("rolled-back");

    const after = await boot(c);
    expect(after.code).toBe(0);
    expect(after.ran).toBe(c.data);
  }, 40_000);

  test("a hub killed while stopping leaves a plan that is abandoned: nothing created, nothing changed", async () => {
    const c = checkout();
    const to = join(c.drive, "records");
    plan(c, [{ classId: "records", to }], "stopping");
    const result = await boot(c);
    expect(result.code).toBe(0);
    expect(result.ran).toBe(c.data);
    expect(recordOf(c).move).toBeNull();
    expect(recordOf(c).classes.records).toEqual({ path: null, generation: 1 });
    expect(existsSync(to)).toBe(false);
    expect(readdirSync(c.drive)).toEqual([]);
    expect(readMovePlan(c.record)!.state).toBe("abandoned");
  }, 20_000);

  test("a move killed in the middle of its copy is abandoned on the next boot: staging deleted, the old folder still live", async () => {
    const c = checkout();
    const to = join(c.drive, "records");
    const moveId = plan(c, [{ classId: "records", to }], "ready");
    const killed = await boot(c, { MAIPAI_MOVE_TEST_KILL: "copied:records" });
    expect(killed.code).toBe(75);
    expect(recordOf(c).move!.steps[0]!.state).toBe("copying");
    expect(readdirSync(c.drive)).toEqual([`.maipai-move-${moveId}-records`]);

    const next = await boot(c);
    expect(next.code).toBe(0);
    expect(next.ran).toBe(c.data);
    expect(recordOf(c).move).toBeNull();
    expect(readdirSync(c.drive)).toEqual([]);
    expect(readFolderMarker(c.data)!.retired).toBeUndefined();
    expect(people(c.data)).toEqual([{ name: "sage" }]);
    expect(readMovePlan(c.record)!.state).toBe("abandoned");
  }, 30_000);
});

describe("the progress page", () => {
  test("names each class and shows full paths only to the machine itself", async () => {
    const c = checkout();
    plan(c, [{ classId: "records", to: join(c.drive, "records") }], "ready");
    const locations = locationsOf(c);
    const remote = moveResponse(new URL("http://hub/api/health"), locations, readMovePlan(c.record), false);
    expect(remote.status).toBe(200);
    const body = (await remote.json()) as { state: string; steps: Array<{ class: string; to: string }> };
    expect(body.state).toBe("moving_data");
    expect(body.steps[0]).toMatchObject({ class: "records", to: "records" });
    const local = await moveResponse(new URL("http://hub/"), locations, readMovePlan(c.record), true).text();
    expect(local).toContain(join(c.drive, "records"));
    const page = await moveResponse(new URL("http://hub/"), locations, readMovePlan(c.record), false).text();
    expect(page).not.toContain(c.drive);
    expect(page).toContain("Household records");
  });
});
