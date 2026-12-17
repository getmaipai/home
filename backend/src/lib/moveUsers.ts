// DATA-LOCATION-02d (docs/dev.md "DATA-LOCATION" section (c), step 3, "Online
// classes"): who uses each class while the hub is up, so an online move pauses
// only them. A class moves online only when it is declared `online` or `empty`
// AND Home has registered its users here; a class with no entry takes the
// offline path (the hub stops), so a forgotten user can never write into a
// folder that was just retired. Database-free: the move engine, the folder
// guard (lib/classFolders.ts) and the storage watch all read it.
import { refreshClassPaths } from "./paths";

export interface ClassUsers {
  /** Stops whatever reads or writes the class folder (an engine, a sidecar,
   * the log file, the backup scheduler). The move waits for it. */
  pause: () => void | Promise<void>;
  /** Starts them again; paths already read the class's new folder. */
  resume: () => void | Promise<void>;
  /** "Download again": fetches the pinned set into the new, empty folder. */
  refetch?: () => void | Promise<void>;
  /** Why the class's own users are not idle enough to move it now. */
  busy?: () => string[];
}

const registry = new Map<string, ClassUsers>();
const moving = new Set<string>();

export function registerClassUsers(classId: string, users: ClassUsers): void {
  registry.set(classId, users);
}

export function classUsers(classId: string): ClassUsers | undefined {
  return registry.get(classId);
}

/** Tests register their own users and clear them afterwards. */
export function __resetClassUsersForTests(): void {
  registry.clear();
  moving.clear();
}

/** True while a move has the class's users paused. */
export function isMoving(classId: string): boolean {
  return moving.has(classId);
}

export function movingClasses(): string[] {
  return [...moving];
}

/** Marks the class moving, then pauses its users. */
export async function pauseClass(classId: string): Promise<void> {
  moving.add(classId);
  await registry.get(classId)?.pause();
}

/** Re-reads every class path (the record may have switched), lifts the
 * moving mark, resumes the users, and on "download again" starts the fetch.
 * A failed fetch is reported, never thrown: the folder already switched. */
export async function resumeClass(classId: string, how: { refetch?: boolean } = {}): Promise<void> {
  refreshClassPaths();
  moving.delete(classId);
  const users = registry.get(classId);
  await users?.resume();
  if (how.refetch && users?.refetch) {
    try {
      await users.refetch();
    } catch (err) {
      console.error(`[move] downloading ${classId} again did not start: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
}
