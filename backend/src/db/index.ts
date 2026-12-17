import { applySkippedMigrations } from "./applySkippedMigrations";
import { Database } from "bun:sqlite";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { migrate } from "drizzle-orm/bun-sqlite/migrator";
import { existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { classDir, dataDir } from "@/lib/paths";
import { closeDataToOtherAccounts } from "@/lib/dataModes";
import { checkSchemaVersion, stampSchemaVersion } from "@/db/schema-version";
import { applyPendingRestore } from "@/lib/restoreStaging";
import { applyPendingFactoryReset } from "@/lib/factoryReset";
import * as schema from "@/db/schema";
import { makeDir } from "@/lib/classFolders";

const here = dirname(fileURLToPath(import.meta.url));
const migrationsFolder = join(here, "migrations");

if (!existsSync(dataDir)) makeDir(dataDir, { recursive: true, mode: 0o700 });

// A staged restore is applied here and nowhere else: this is the only
// moment in the hub's life when no handle is open on hub.db and no
// request is in flight (lib/restoreStaging.ts explains why that matters
// and why restore is staged rather than swapped live).
const applied = applyPendingRestore();
export const restoreWasApplied = Boolean(applied);
if (applied) {
  console.log(`[restore] applied backup ${applied.filename} staged at ${applied.stagedAt}`);
}

// Step 9: a staged factory reset applies the same way, at the same
// moment - see lib/factoryReset.ts's own header for why. Checked after
// a pending restore, not before: were both somehow staged at once (they
// shouldn't be - routes/storage.ts's stageFactoryReset route is a
// separate action from restoring), applying the restore first and then
// wiping it via the reset is the safer order, since the reset's own
// backup was taken after the restore was staged.
const resetApplied = applyPendingFactoryReset();
if (resetApplied) {
  console.log(`[factory-reset] applied - staged at ${resetApplied.stagedAt}, backed up to ${resetApplied.backupFilename} first`);
}

const dbPath = join(dataDir, "hub.db");
const ownCopies = process.env.MAIPAI_BACKUP_DIR === undefined ? [classDir("backups"), classDir("received-backups")] : [];
closeDataToOtherAccounts(dataDir, ownCopies);
const sqlite = new Database(dbPath);
sqlite.exec("PRAGMA journal_mode = WAL");
sqlite.exec("PRAGMA foreign_keys = ON");
// Other processes open this file too (the screenshot and seed scripts, the installer's checks) while the hub boots; without a wait a
// writer that meets another's write lock fails at once with "database is locked", so a short wait lets it queue behind it.
sqlite.exec("PRAGMA busy_timeout = 5000");

// Guard first: a too-new database must never be touched, not even by the
// migrator, or a rollback could half-apply a migration meant for a newer
// schema. See db/schema-version.ts.
checkSchemaVersion(sqlite);

export const db = drizzle(sqlite, { schema });

applySkippedMigrations(sqlite, migrationsFolder);
migrate(db, { migrationsFolder });
stampSchemaVersion(sqlite);

export { sqlite, dbPath };
