// DATA-LOCATION-02c: the move routes on Settings > Storage, and the first
// boot's proof. Each case builds its own household under a temp folder (every
// class marked at generation 1, a record listing them) and swaps it in with
// __setMoveControlForTests, so nothing here reads this checkout's data or this
// account's real record. The stop is a recorder: the hub never exits here.
import { afterAll, afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readDataLocation, readFolderMarker, writeDataLocation, writeFolderMarker, type DataLocation } from "@maipai/core/src/dataLocation";
import { DATA_CLASSES } from "@/lib/dataClasses";
import { locateClass, resolveLocations, type BootLocations } from "@/lib/dataRecord";
import { runMove } from "@/lib/dataMove";
import { __setMoveControlForTests, proveMoveAtBoot, type MoveControlDeps } from "@/lib/moveControl";
import { readMovePlan, writeMovePlan } from "@/lib/movePlan";
import { TestClient } from "./client";
import { resetDb } from "./reset-db";

const HOUSEHOLD = "01J9ZZZZZZZZZZZZZZZZZZZZZZ";
const dirs: string[] = [];
afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});
beforeEach(() => resetDb());
afterEach(() => __setMoveControlForTests(null));

function household(name: string, env: Record<string, string> = {}) {
  const root = mkdtempSync(join(tmpdir(), `move-routes-${name}-`));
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
  writeFileSync(join(data, "people", "photo.jpg"), "a photo");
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
  const locations = resolveLocations({ env: { MAIPAI_DATA_LOCATION_PATH: recordPath, ...env }, repoRoot: repo });
  return { root, repo, data, drive, recordPath, locations };
}
type Household = ReturnType<typeof household>;

function control(h: Household, extra: Partial<MoveControlDeps> = {}) {
  const calls = { backups: 0, stops: [] as string[] };
  __setMoveControlForTests({
    locations: h.locations,
    supervised: () => true,
    busy: () => [],
    backup: async () => {
      calls.backups += 1;
      return { filename: "backup-test.maipai", createdAt: new Date().toISOString() };
    },
    stop: (_recordPath, moveId) => void calls.stops.push(moveId),
    backupHolding: () => null,
    seams: { freeBytes: () => 1e15 },
    ...extra,
  });
  return calls;
}

const recordOf = (h: Household): DataLocation => readDataLocation(h.recordPath)!;

async function owner(): Promise<TestClient> {
  const client = new TestClient();
  expect((await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" })).status).toBeLessThan(300);
  return client;
}

describe("POST /api/storage/move and its preflight", () => {
  test("an adult who is not an admin is refused", async () => {
    const h = household("adult");
    control(h);
    const client = await owner();
    const adultRes = await client.post("/api/people", { displayName: "Marlow", role: "adult", secret: "0000" });
    const adultId = ((await adultRes.json()) as { id: string }).id;
    const adult = new TestClient();
    await adult.post("/api/auth/verify-secret", { personId: adultId, secret: "0000" });
    const res = await adult.post("/api/storage/move/preflight", { moves: [{ classId: "records", to: join(h.drive, "records") }] });
    expect(res.status).toBe(403);
  });

  test("a hub without its restart loop refuses, and nothing changes", async () => {
    const h = household("unsupervised");
    const calls = control(h, { supervised: () => false });
    const client = await owner();
    const moves = [{ classId: "records", to: join(h.drive, "records") }];
    const pre = (await (await client.post("/api/storage/move/preflight", { moves })).json()) as { ok: boolean; problems: string[]; supervised: boolean };
    expect(pre.ok).toBe(false);
    expect(pre.supervised).toBe(false);
    expect(pre.problems.join(" ")).toContain("restart loop");
    const res = await client.post("/api/storage/move", { moves });
    expect(res.status).toBe(409);
    expect(calls.backups).toBe(0);
    expect(calls.stops).toEqual([]);
    expect(recordOf(h).move).toBeNull();
    expect(readMovePlan(h.recordPath)).toBeNull();
  });

  test("a source set by MAIPAI_DATA_DIR refuses", async () => {
    const h = household("envsource");
    const envDir = join(h.root, "envdata");
    mkdirSync(envDir);
    const locations: BootLocations = { ...h.locations, envDataDir: envDir, env: { ...h.locations.env, MAIPAI_DATA_DIR: envDir } };
    const calls = control(h, { locations });
    const client = await owner();
    const res = await client.post("/api/storage/move", { moves: [{ classId: "records", to: join(h.drive, "records") }] });
    expect(res.status).toBe(409);
    expect(((await res.json()) as { problems: string[] }).problems.join(" ")).toContain("MAIPAI_DATA_DIR");
    expect(calls.backups).toBe(0);
  });

  test("a busy hub refuses with the reason", async () => {
    const h = household("busy");
    const calls = control(h, { busy: () => ["A model download is running. Wait until it finishes, then move."] });
    const client = await owner();
    const res = await client.post("/api/storage/move", { moves: [{ classId: "records", to: join(h.drive, "records") }] });
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: string }).error).toContain("download");
    expect(calls.backups).toBe(0);
    expect(recordOf(h).move).toBeNull();
  });

  test("too little space on the target drive refuses", async () => {
    const h = household("space");
    const calls = control(h, { seams: { freeBytes: () => 1_000, sameVolume: () => false } });
    const client = await owner();
    const res = await client.post("/api/storage/move", { moves: [{ classId: "people-files", to: join(h.drive, "people") }] });
    expect(res.status).toBe(409);
    expect(((await res.json()) as { problems: string[] }).problems.join(" ")).toContain("free and the move needs");
    expect(calls.backups).toBe(0);
  });

  test("a failed backup stops the move before anything is written", async () => {
    const h = household("backupfail");
    const calls = control(h, {
      backup: async () => {
        throw new Error("the backup drive is full");
      },
    });
    const client = await owner();
    const res = await client.post("/api/storage/move", { moves: [{ classId: "records", to: join(h.drive, "records") }] });
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: string }).error).toContain("the backup drive is full");
    expect(calls.stops).toEqual([]);
    expect(recordOf(h).move).toBeNull();
    expect(readMovePlan(h.recordPath)).toBeNull();
  });

  test("a relative target is refused", async () => {
    const h = household("relative");
    control(h);
    const client = await owner();
    expect((await client.post("/api/storage/move", { moves: [{ classId: "records", to: "drive/records" }] })).status).toBe(400);
  });

  test("an accepted move backs up, records planned steps and the plan, then stops the hub; GET shows it", async () => {
    const h = household("accepted");
    const calls = control(h);
    const client = await owner();
    const to = join(h.drive, "records");
    const res = await client.post("/api/storage/move", { moves: [{ classId: "records", to }] });
    expect(res.status).toBe(202);
    const body = (await res.json()) as { moveId: string; backup: { filename: string } };
    expect(calls.backups).toBe(1);
    expect(calls.stops).toEqual([body.moveId]);
    const move = recordOf(h).move!;
    expect(move.id).toBe(body.moveId);
    expect(move.steps).toEqual([expect.objectContaining({ class: "records", to, state: "planned", previous: { path: null, generation: 1 } })]);
    const plan = readMovePlan(h.recordPath)!;
    expect(plan).toMatchObject({ moveId: body.moveId, state: "stopping", requests: [{ classId: "records", to }], backup: { filename: "backup-test.maipai" } });
    // Nothing on disk moved yet: that is the stopped hub's next boot.
    expect(existsSync(to)).toBe(false);

    const status = (await (await client.get("/api/storage/move")).json()) as { move: { id: string }; plan: { state: string }; supervised: boolean };
    expect(status.move.id).toBe(body.moveId);
    expect(status.plan.state).toBe("stopping");

    // A second move while this one is unfinished is refused.
    const again = await client.post("/api/storage/move/preflight", { moves: [{ classId: "logs", to: join(h.drive, "logs") }] });
    expect(((await again.json()) as { ok: boolean }).ok).toBe(false);
  });
});

/** Runs a real copy of one class to the drive and proves it, as a finished
 * move leaves things. */
async function provenMove(h: Household, classId: string, to: string): Promise<string> {
  const run = await runMove({ locations: h.locations, moves: [{ classId, to }], sameVolume: () => false, freeBytes: () => 1e15 });
  const now = new Date().toISOString();
  writeMovePlan(h.recordPath, { moveId: run.moveId, state: "switched", requests: [{ classId, to }], requestedAt: now, updatedAt: now, backup: null });
  const proof = await proveMoveAtBoot({ port: 0, locations: h.locations, checks: { quickCheck: () => "ok", signIn: async () => true, decryptOneSecret: () => false, decryptOnePrint: () => false, loadCaKey: () => false } });
  expect(proof).toMatchObject({ ok: true, proved: [classId] });
  return run.moveId;
}

describe("POST /api/storage/move/delete-old-copy", () => {
  test("a move that left nothing behind shows no old copy", async () => {
    const h = household("gone");
    const old = locateClass(h.locations, "people-files").path;
    await provenMove(h, "people-files", join(h.drive, "people"));
    rmSync(old, { recursive: true, force: true });
    control(h);
    const client = await owner();
    const status = (await (await client.get("/api/storage/move")).json()) as { oldCopies: unknown[] };
    expect(status.oldCopies).toEqual([]);
  });

  test("an irreplaceable folder keeps its old copy until a backup after the move holds it", async () => {
    const h = household("delete");
    const to = join(h.drive, "people");
    const old = locateClass(h.locations, "people-files").path;
    const moveId = await provenMove(h, "people-files", to);
    let holding: string | null = null;
    const asked: Array<[string, string, string]> = [];
    control(h, { backupHolding: (classId, after, folder) => (asked.push([classId, after, folder]), holding) });
    const client = await owner();

    const status = (await (await client.get("/api/storage/move")).json()) as { oldCopies: Array<{ classId: string; deletable: boolean; reason: string }> };
    expect(status.oldCopies).toEqual([expect.objectContaining({ classId: "people-files", deletable: false })]);
    const refused = await client.post("/api/storage/move/delete-old-copy", { moveId, classId: "people-files" });
    expect(refused.status).toBe(409);
    expect(((await refused.json()) as { error: string }).error).toContain("Back up first");
    expect(readFileSync(join(old, "photo.jpg"), "utf8")).toBe("a photo");
    // The gate asks about the class's new folder.
    expect(asked.at(-1)?.[0]).toBe("people-files");
    expect(asked.at(-1)?.[2]).toBe(to);

    holding = "backup-after-the-move.db.enc";
    expect((await client.post("/api/storage/move/delete-old-copy", { moveId, classId: "people-files" })).status).toBe(200);
    expect(existsSync(join(old, "photo.jpg"))).toBe(false);
    expect(readFileSync(join(to, "photo.jpg"), "utf8")).toBe("a photo");
  });

  test("a class that can be rebuilt needs no backup; an unknown move deletes nothing", async () => {
    const h = household("rebuildable");
    const to = join(h.drive, "previews");
    const old = locateClass(h.locations, "previews").path;
    const moveId = await provenMove(h, "previews", to);
    control(h);
    const client = await owner();
    expect((await client.post("/api/storage/move/delete-old-copy", { moveId: "01J9YYYYYYYYYYYYYYYYYYYYYY", classId: "previews" })).status).toBe(409);
    expect(existsSync(old)).toBe(true);
    expect((await client.post("/api/storage/move/delete-old-copy", { moveId, classId: "nope" })).status).toBe(400);
    expect((await client.post("/api/storage/move/delete-old-copy", { moveId, classId: "previews" })).status).toBe(200);
    expect(existsSync(old)).toBe(false);
  });
});

describe("the first boot's proof", () => {
  test("a failed check marks nothing healthy; a passing proof marks every switched step healthy", async () => {
    const h = household("proof");
    const to = join(h.drive, "people");
    const run = await runMove({ locations: h.locations, moves: [{ classId: "people-files", to }], sameVolume: () => false, freeBytes: () => 1e15 });
    const failing = await proveMoveAtBoot({ port: 0, locations: h.locations, checks: { quickCheck: () => "row 3 missing from index", signIn: async () => false, decryptOneSecret: () => false, decryptOnePrint: () => false, loadCaKey: () => false } });
    expect(failing!.ok).toBe(false);
    expect(failing!.failures.join(" ")).toContain("row 3 missing");
    expect(failing!.failures.join(" ")).toContain("sign-in");
    expect(recordOf(h).move!.steps[0]!.state).toBe("switched");

    const unreadable = await proveMoveAtBoot({ port: 0, locations: h.locations, checks: { quickCheck: () => "ok", signIn: async () => true, decryptOneSecret: () => false, decryptOnePrint: () => false, loadCaKey: () => false, readOneFile: () => false } });
    expect(unreadable!.failures.join(" ")).toContain("a file in people-files");

    const passing = await proveMoveAtBoot({ port: 0, locations: h.locations, checks: { quickCheck: () => "ok", signIn: async () => true, decryptOneSecret: () => false, decryptOnePrint: () => false, loadCaKey: () => false } });
    expect(passing).toMatchObject({ moveId: run.moveId, ok: true, proved: ["people-files"] });
    expect(recordOf(h).move!.steps[0]!.state).toBe("healthy");
    expect(readFolderMarker(to)!.generation).toBe(2);
    expect(await proveMoveAtBoot({ port: 0, locations: h.locations })).toBeNull();
  });
});
