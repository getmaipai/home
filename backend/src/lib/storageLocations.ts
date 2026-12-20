// DATA-LOCATION-02a part 1: what the Storage page lists about where the
// household's data lives. One row per declared data class (in DATA_CLASSES'
// own order), plus one row per distinct volume those folders sit on. Nothing
// here creates a folder: a class whose drive is away reads as unavailable
// with a size of 0, which is the whole point of the row.
import { readdirSync, statSync } from "node:fs";
import { readdir, realpath } from "node:fs/promises";
import { join } from "node:path";
import { diskFacts as readDiskFacts, type DiskFacts } from "@maipai/core/src/diskFacts";
import { DATA_CLASSES } from "@/lib/dataClasses";
import { accessMessage, isAccessError, type AccessSeams } from "@/lib/folderAccess";
import { locateClass, unavailableClasses, type BootLocations } from "@/lib/dataRecord";
import { checkPlacement, type PlacementRow } from "@/lib/placement";
import { walkFiles } from "@/lib/storage";

/** Which of `env`, `record` or `default` decided a class's folder. */
export type LocationSource = "env" | "record" | "default";

export interface StorageLocationClass {
  id: string;
  title: string;
  level: "basic" | "advanced" | "expert";
  /** The absolute folder this class resolves to, whether or not it exists. */
  folder: string;
  source: LocationSource;
  /** False when this boot's check refused the class or the folder is not there. */
  available: boolean;
  /** Bytes of the regular files under the folder, 0 when there is none. */
  sizeBytes: number;
  /** The mount point of the volume holding the folder, null when unknown. */
  drive: string | null;
}

export interface StorageLocationDisk {
  mountPoint: string;
  label: string;
  filesystem: string;
  /** Internal, external or network, as the operating system reports it. */
  kind: DiskFacts["kind"];
  /** Null when the operating system does not report free space. */
  freeBytes: number | null;
  /** The text of every placement row whose class sits on this disk. */
  warnings: string[];
}

export interface StorageLocations {
  classes: StorageLocationClass[];
  disks: StorageLocationDisk[];
}

function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

/** The bytes of every regular file under `folder`. Links are neither followed
 * nor counted (walkFiles()'s own rule), and a folder that is not there is 0. */
function folderBytes(folder: string): number {
  if (!isDirectory(folder)) return 0;
  let total = 0;
  walkFiles(folder, (path) => {
    try {
      total += statSync(path).size;
    } catch { /* a file removed mid-walk simply stops counting */ }
  });
  return total;
}

/** One disk per volume: the mount point names it, and a folder above another
 * folder's one is the same volume, never two. */
function diskKey(facts: DiskFacts): string {
  return facts.identity.mountPoint;
}

/** The drives plugged into or mounted on a Mac, whether or not they hold
 * anything of MaiPai's. The startup disk's entry is a link to / and is left to
 * the class rows. Other systems list only the drives in use. */
export async function mountedVolumes(): Promise<string[]> {
  if (process.platform !== "darwin") return [];
  try {
    const paths = (await readdir("/Volumes")).filter((name) => !name.startsWith(".")).map((name) => join("/Volumes", name));
    return (await Promise.all(paths.map(async (path) => {
      try { return await realpath(path) === path ? path : null; }
      catch { return path; }
    }))).filter((path): path is string => path !== null);
  } catch {
    return [];
  }
}

export interface ListSeams extends AccessSeams {
  readVolumeDir?: (path: string) => string[] | Promise<string[]>;
  volumes?: () => string[] | Promise<string[]>;
  probeVolume?: (path: string) => Promise<DiskFacts>;
  volumeTimeoutMs?: number;
}

async function withTimeout<T>(probe: () => Promise<T>, timeoutMs: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      probe(),
      new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("volume probe timed out")), timeoutMs); }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

/** Every class of DATA_CLASSES, in order, with its folder, size and disk, and
 * one row per distinct volume those folders sit on. `facts` reads the volume a
 * folder is on; a call that throws leaves that class without a drive and adds
 * no disk. Creates nothing. */
export async function listLocations(
  locations: BootLocations,
  facts: (path: string) => Promise<DiskFacts> = readDiskFacts,
  seams: ListSeams = {},
): Promise<StorageLocations> {
  const readDir = seams.readVolumeDir ?? seams.readDir ?? ((path: string) => readdir(path));
  /** Why MaiPai cannot read a folder, or null when the OS does not refuse it. */
  const refusal = async (path: string): Promise<string | null> => {
    try {
      await withTimeout(() => Promise.resolve(readDir(path)), seams.volumeTimeoutMs ?? 3000);
    } catch (err) {
      if (isAccessError(err)) return accessMessage(err, path, seams);
      if (err instanceof Error && err.message === "volume probe timed out") {
        return "This drive is unavailable. Check that it is connected and try again.";
      }
    }
    return null;
  };
  const refusals = new Map<string, string>();
  const refused = unavailableClasses();
  const located = DATA_CLASSES.map((cls) => ({ cls, ...locateClass(locations, cls.id) }));
  const layout: Record<string, string> = Object.fromEntries(located.map(({ cls, path }) => [cls.id, path]));

  // One read per folder, shared with the placement check: the OS tools behind diskFacts are
  // not free, and several classes sit inside the same folder.
  const reads = new Map<string, Promise<DiskFacts>>();
  const readOnce = ((path: string) => {
    let pending: Promise<DiskFacts> | undefined = reads.get(path);
    if (!pending) {
      pending = facts(path);
      reads.set(path, pending);
    }
    return pending;
  }) satisfies (path: string) => Promise<DiskFacts>;

  let placement: PlacementRow[] = [];
  try {
    // Refusals judge a folder someone is about to choose; a folder already in use only gets warnings.
    placement = (await checkPlacement(layout, { facts: readOnce })).filter((row) => row.kind === "warning");
  } catch { /* a broken placement check costs the warnings, never the rows */ }

  const factsByClass = new Map<string, DiskFacts>();
  const measuredSizes = new Map<string, number>();
  await Promise.all(located.map(async ({ cls, path }) => {
    try {
      factsByClass.set(cls.id, await readOnce(path));
    } catch { /* the OS cannot name this folder's volume */ }
    try {
      measuredSizes.set(cls.id, folderBytes(path));
    } catch (err) {
      // A refused drive costs its sizes and says why, never the whole list.
      if (!isAccessError(err)) throw err;
      refusals.set(cls.id, accessMessage(err, path, seams));
    }
  }));

  const classes: StorageLocationClass[] = located.map(({ cls, path, source }) => {
    const value = factsByClass.get(cls.id);
    return {
      id: cls.id,
      title: cls.title,
      level: cls.level,
      folder: path,
      source,
      available: !refused.has(cls.id) && !refusals.has(cls.id) && isDirectory(path),
      sizeBytes: measuredSizes.get(cls.id) ?? 0,
      drive: value ? value.identity.mountPoint : null,
    };
  });

  const disks: StorageLocationDisk[] = [];
  const seen = new Set<string>();
  for (const { cls, path } of located) {
    const value = factsByClass.get(cls.id);
    if (!value || refused.has(cls.id) || !isDirectory(path)) continue;
    const key = diskKey(value);
    if (seen.has(key)) continue;
    seen.add(key);
    const warnings: string[] = [];
    for (const row of placement) {
      if (row.class !== cls.id) continue;
      if (!warnings.includes(row.text)) warnings.push(row.text);
    }
    // Every other class on this same volume contributes its own rows too.
    for (const other of located) {
      if (other.cls.id === cls.id) continue;
      const otherFacts = factsByClass.get(other.cls.id);
      if (!otherFacts || diskKey(otherFacts) !== key) continue;
      for (const row of placement) {
        if (row.class !== other.cls.id) continue;
        if (!warnings.includes(row.text)) warnings.push(row.text);
      }
    }
    for (const other of located) {
      const why = refusals.get(other.cls.id);
      const otherFacts = factsByClass.get(other.cls.id);
      if (why && otherFacts && diskKey(otherFacts) === key && !warnings.includes(why)) warnings.push(why);
    }
    disks.push({
      mountPoint: value.identity.mountPoint,
      label: value.identity.label,
      filesystem: value.filesystem,
      kind: value.kind,
      freeBytes: value.freeBytes === "unknown" ? null : value.freeBytes,
      warnings,
    });
  }

  // Mounted drives that hold nothing yet: a person picking where to move a
  // folder sees them here, with the fix when MaiPai is not allowed to read one.
  for (const volume of await (seams.volumes?.() ?? [])) {
    let value: DiskFacts | null = null;
    try {
      const probe = seams.probeVolume ?? facts;
      value = await withTimeout(() => probe(volume), seams.volumeTimeoutMs ?? 3000);
    } catch { /* the OS cannot name it; the refusal below may still */ }
    // A network share that stopped answering would block this read, so only drives are probed.
    const why = !value ? "This drive is unavailable. Check that it is connected and try again." : value.identity.network ? null : await refusal(volume);
    if (!value && !why) continue;
    const key = value ? diskKey(value) : volume;
    if (seen.has(key)) continue;
    seen.add(key);
    disks.push({
      mountPoint: key,
      label: value?.identity.label || volume.split("/").pop() || volume,
      filesystem: value?.filesystem ?? "unknown",
      kind: value?.kind ?? "unknown",
      freeBytes: !value || value.freeBytes === "unknown" ? null : value.freeBytes,
      warnings: why ? [why] : [],
    });
  }

  return { classes, disks };
}
