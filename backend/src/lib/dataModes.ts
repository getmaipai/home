// PC-GRANTS-01 slice 0 (threat G8): the database and its copies are for the account that runs Home. A coding agent, or anyone else, signed in as
// another account on this computer reads none of it. Called before the database is opened, so SQLite's -wal and -shm take the closed mode too.
import { chmodSync, closeSync, existsSync, openSync } from "node:fs";
import { join } from "node:path";

function close(path: string, mode: number): void {
  if (!existsSync(path)) return;
  try { chmodSync(path, mode); } catch { console.warn("[data-modes] could not close a data file to other accounts; check who owns the data folder"); }
}

/** `copies` are Home's own backup folders. A folder the household chose (MAIPAI_BACKUP_DIR) is theirs to share, so it is not passed here. */
export function closeDataToOtherAccounts(dataDir: string, copies: string[] = []): void {
  close(dataDir, 0o700);
  const db = join(dataDir, "hub.db");
  if (!existsSync(db)) try { closeSync(openSync(db, "a", 0o600)); } catch { /* opening the database reports it */ }
  for (const name of ["hub.db", "hub.db-wal", "hub.db-shm", "hub.db.pre-restore", "hub.db.pending-restore"]) close(join(dataDir, name), 0o600);
  for (const folder of copies) close(folder, 0o700);
}
