// DATA-LOCATION-02a part 1: the Storage page's location list. Every case runs in its own
// temp folder with a fake disk-facts reader, so nothing here depends on this checkout's data
// or on the drives this machine happens to have.
import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DiskFacts } from "@maipai/core/src/diskFacts";
import { DATA_CLASSES } from "@/lib/dataClasses";
import type { BootLocations } from "@/lib/dataRecord";
import { listLocations } from "@/lib/storageLocations";
import { setStorageLocationSeamsForTest } from "@/routes/storage";
import { TestClient } from "./client";
import { resetDb } from "./reset-db";

const dirs: string[] = [];
afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

function base(name: string): string {
  const dir = mkdtempSync(join(tmpdir(), `storage-locations-${name}-`));
  dirs.push(dir);
  return dir;
}

/** A checkout whose root is a temp folder, with no location record yet, so every class falls
 * back to its default folder under that root. */
function checkout(name: string) {
  const root = base(name);
  const repo = join(root, "repo");
  mkdirSync(repo, { recursive: true });
  const recordPath = join(root, "account", "data-location.json");
  const locations: BootLocations = {
    env: { MAIPAI_DATA_LOCATION_PATH: recordPath },
    repoRoot: repo,
    defaultRoot: join(repo, "data"),
    recordPath,
    record: null,
  };
  return { root, repo, locations };
}

const factsFor = (identity: { id: string; label: string; mountPoint: string }, overrides: Partial<DiskFacts> = {}): DiskFacts => ({
  identity: { ...identity, relativePath: "", network: false },
  filesystem: "apfs",
  kind: "internal",
  medium: "solid-state",
  physicalDisk: "disk1",
  noexec: false,
  ownershipIgnored: false,
  freeBytes: 500_000_000_000,
  totalBytes: 1_800_000_000_000,
  ...overrides,
});

/** Reads facts per path prefix; a path under no prefix has no facts at all, which is how a
 * disconnected drive reads. */
function reader(byPrefix: Array<[string, DiskFacts]>) {
  return async (path: string): Promise<DiskFacts> => {
    for (const [prefix, value] of byPrefix) if (path.startsWith(prefix)) return value;
    throw new Error(`no facts for ${path}`);
  };
}

/** The bytes of every regular file under `folder`, counted the way the caller counts them. */
function measured(folder: string): number {
  let total = 0;
  for (const entry of readdirSync(folder, { withFileTypes: true })) {
    const path = join(folder, entry.name);
    if (entry.isDirectory()) total += measured(path);
    else if (entry.isFile()) total += statSync(path).size;
  }
  return total;
}

describe("listLocations()", () => {
  test("lists every data class, in DATA_CLASSES' order", async () => {
    const { locations } = checkout("order");
    const { classes } = await listLocations(locations, reader([["/", factsFor({ id: "disk1", label: "Internal", mountPoint: "/" })]]));
    expect(classes.map((row) => row.id)).toEqual(DATA_CLASSES.map((cls) => cls.id));
    expect(classes.every((row) => row.title.length > 0 && ["basic", "advanced", "expert"].includes(row.level))).toBe(true);
    expect(classes.every((row) => ["env", "record", "default"].includes(row.source))).toBe(true);
  });

  test("a folder that is not there reads unavailable with a size of 0, and stays uncreated", async () => {
    const { root, locations } = checkout("missing");
    const records = join(root, "repo", "data");
    mkdirSync(records, { recursive: true });
    writeFileSync(join(records, "note.txt"), "household");
    const facts = factsFor({ id: "disk1", label: "Internal", mountPoint: "/" });
    const { classes } = await listLocations(locations, reader([["/", facts]]));

    const cache = classes.find((row) => row.id === "cache")!;
    expect(existsSync(cache.folder)).toBe(false);
    expect(cache.available).toBe(false);
    expect(cache.sizeBytes).toBe(0);
    expect(existsSync(cache.folder)).toBe(false);

    const recordsRow = classes.find((row) => row.id === "records")!;
    expect(recordsRow.available).toBe(true);
    expect(recordsRow.sizeBytes).toBe(measured(records));
    expect(recordsRow.drive).toBe("/");
  });

  test("two folders on one volume give one disk row and no install-time refusals", async () => {
    const { root, locations } = checkout("one-disk");
    const records = join(root, "repo", "data");
    mkdirSync(join(records, "keys"), { recursive: true });
    mkdirSync(join(records, "models"), { recursive: true });
    const internal = factsFor({ id: "disk1", label: "Internal", mountPoint: "/" });
    const library = factsFor({ id: "disk2", label: "Library", mountPoint: "/Volumes/library" });
    const { classes, disks } = await listLocations(locations, reader([
      [join(records, "models"), library],
      [records, internal],
    ]));

    expect(new Set(classes.map((row) => row.drive)).size).toBeGreaterThan(1);
    expect(disks).toHaveLength(2);
    const shared = disks.filter((disk) => disk.mountPoint === "/");
    expect(shared).toHaveLength(1);
    expect(shared[0]?.label).toBe("Internal");
    expect(shared[0]?.filesystem).toBe("apfs");
    expect(shared[0]?.freeBytes).toBe(500_000_000_000);
    // Refusals are for a folder being chosen, never for the ones in use.
    expect(shared[0]?.warnings.some((text) => text.includes("overlap") || text.includes("already holds files"))).toBe(false);
  });

  test("a class whose drive cannot be read has no drive and adds no disk", async () => {
    const { root, locations } = checkout("no-facts");
    const records = join(root, "repo", "data");
    mkdirSync(records, { recursive: true });
    const { classes, disks } = await listLocations(locations, reader([["/", factsFor({ id: "disk1", label: "Internal", mountPoint: "/" })]]));
    expect(disks).toHaveLength(1);
    expect(classes.every((row) => row.drive === "/")).toBe(true);
  });
});

describe("GET /api/storage/locations", () => {
  test("an adult without an admin role is refused", async () => {
    setStorageLocationSeamsForTest({ volumes: () => [] });
    resetDb();
    const ownerClient = new TestClient();
    await ownerClient.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
    const adultRes = await ownerClient.post("/api/people", { displayName: "Marlow", role: "adult", secret: "0000" });
    const adult = (await adultRes.json()) as { id: string };
    const adultClient = new TestClient();
    await adultClient.post("/api/auth/verify-secret", { personId: adult.id, secret: "0000" });
    expect((await adultClient.get("/api/storage/locations")).status).toBe(403);

    const ownerRes = await ownerClient.get("/api/storage/locations");
    expect(ownerRes.status).toBe(200);
    const body = (await ownerRes.json()) as { classes: Array<{ id: string }> };
    expect(body.classes.map((row) => row.id)).toEqual(DATA_CLASSES.map((cls) => cls.id));
    setStorageLocationSeamsForTest({});
  });
});

describe("listLocations() and mounted drives", () => {
  test("lists a mounted drive that holds nothing yet, with why MaiPai cannot read it", async () => {
    const { locations, root } = checkout("volumes");
    const open = join(root, "open");
    const shut = join(root, "shut");
    mkdirSync(open);
    mkdirSync(shut);
    const { disks } = await listLocations(
      locations,
      reader([
        [open, factsFor({ id: "disk2", label: "Open", mountPoint: open }, { kind: "external" })],
        [shut, factsFor({ id: "disk3", label: "Shut", mountPoint: shut }, { kind: "external" })],
        ["/", factsFor({ id: "disk1", label: "Internal", mountPoint: "/" })],
      ]),
      {
      volumes: () => [open, shut],
      probeVolume: reader([
        [open, factsFor({ id: "disk2", label: "Open", mountPoint: open }, { kind: "external" })],
        [shut, factsFor({ id: "disk3", label: "Shut", mountPoint: shut }, { kind: "external" })],
      ]),
        platform: "darwin",
        readDir: (path) => {
          if (path === shut) throw Object.assign(new Error("EPERM"), { code: "EPERM", path });
          return [];
        },
      },
    );
    expect(disks.map((disk) => disk.label)).toEqual(["Open", "Shut"]);
    expect(disks[0]!.warnings).toEqual([]);
    expect(disks[1]!.warnings.join(" ")).toContain("Full Disk Access");
  });

  test("a volume probe that never resolves becomes an unavailable disk", async () => {
    const { locations } = checkout("hung-volume");
    const volume = "/fake/hung-volume";
    const { disks } = await listLocations(
      locations,
      reader([["/", factsFor({ id: "disk1", label: "Internal", mountPoint: "/" })]]),
      {
        volumes: () => [volume],
        probeVolume: () => new Promise<DiskFacts>(() => {}),
        volumeTimeoutMs: 10,
      },
    );
    const unavailable = disks.find((disk) => disk.mountPoint === volume)!;
    expect(unavailable.label).toBe("hung-volume");
    expect(unavailable.warnings).toEqual(["This drive is unavailable. Check that it is connected and try again."]);
  });

  test("facts can resolve while a hung folder read becomes unavailable", async () => {
    const { locations } = checkout("hung-read");
    const volume = "/fake/hung-read";
    const { disks } = await listLocations(
      locations,
      reader([["/", factsFor({ id: "disk1", label: "Internal", mountPoint: "/" })]]),
      {
        volumes: () => [volume],
        probeVolume: async () => factsFor({ id: "disk2", label: "Hung read", mountPoint: volume }, { kind: "external" }),
        readVolumeDir: () => new Promise<never>(() => {}),
        volumeTimeoutMs: 10,
      },
    );
    const unavailable = disks.find((disk) => disk.mountPoint === volume)!;
    expect(unavailable.warnings).toEqual(["This drive is unavailable. Check that it is connected and try again."]);
  });
});
