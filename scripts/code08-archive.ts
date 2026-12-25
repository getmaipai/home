// Intent: CODE-08 end-state prep (2026-12-24 plan, step E item 2): writes a verified, ENCRYPTED archive of coding_messages and
// coding_queued_messages from a COPY of the database, then proves it (decrypt, row counts and SHA-256 per table against the source read again)
// and refuses to report success on any mismatch (the archive is then removed). It never deletes or changes a source row.
// Usage: bun scripts/code08-archive.ts <path-to-a-COPY-of-the-database> <output-folder>
// Encryption is the household backup key through backend/src/lib/backupCrypto.ts (AES-256-GCM, the same file format as the .db.enc backups);
// the key is read from the keystore of the data folder this process runs with (MAIPAI_DATA_DIR), never written anywhere.
// Pre-migration hook question: the plan leaves open whether the drop migration calls this. It is a STANDALONE step run before the drop
// release; the migration's own refusal check (messages not matched by parts) stays separate. Takes no default path, refuses the installed
// hub's folder. Not run on live-shaped data.
import { Database } from "bun:sqlite";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { decryptFileHashed, encryptFileHashed } from "../backend/src/lib/backupCrypto";
import { refuseLivePath, NOT_RUN_NOTE } from "./code08Common";

export const ARCHIVE_TABLES = ["coding_messages", "coding_queued_messages"] as const;
type TableName = (typeof ARCHIVE_TABLES)[number];
export interface TableProof { rows: number; sha256: string }
export type Proofs = Record<TableName, TableProof>;

const sha = (text: string) => createHash("sha256").update(text).digest("hex");

/** One JSON line per row, columns exactly as stored (parts stay the stored text), ordered by id. */
function lines(db: Database, table: TableName): string[] {
  return (db.query(`SELECT * FROM ${table} ORDER BY id`).all() as Record<string, unknown>[]).map((r) => JSON.stringify({ t: table, row: r }));
}
const proofOf = (ls: string[]): TableProof => ({ rows: ls.length, sha256: sha(ls.join("\n")) });

function readSource(path: string): { lines: Record<TableName, string[]>; counts: Record<TableName, number> } {
  const db = new Database(path, { readonly: true });
  try {
    db.exec("BEGIN");
    const out = {} as Record<TableName, string[]>;
    const counts = {} as Record<TableName, number>;
    for (const t of ARCHIVE_TABLES) { out[t] = lines(db, t); counts[t] = (db.query(`SELECT COUNT(*) AS n FROM ${t}`).get() as { n: number }).n; }
    db.exec("COMMIT");
    return { lines: out, counts };
  } finally { db.close(); }
}

export interface ArchiveOptions {
  dbPath: string;
  outDir: string;
  env?: Record<string, string | undefined>;
  /** Test seam: runs after the archive is written and before it is verified. */
  beforeVerify?: (archivePath: string) => void;
}
export interface ArchiveResult { ok: boolean; archivePath: string | null; manifestPath: string | null; proofs: Proofs | null; reason: string | null }

export async function writeArchive(opts: ArchiveOptions): Promise<ArchiveResult> {
  const fail = (reason: string, archivePath: string | null = null): ArchiveResult => {
    if (archivePath) rmSync(archivePath, { force: true });
    return { ok: false, archivePath: null, manifestPath: null, proofs: null, reason };
  };
  let dbPath: string; let outDir: string;
  try {
    dbPath = refuseLivePath(opts.dbPath, "code08-archive database", opts.env);
    outDir = refuseLivePath(opts.outDir, "code08-archive output folder", opts.env);
  } catch (e) { return fail((e as Error).message); }
  if (!existsSync(dbPath)) return fail(`database not found: ${dbPath}`);
  mkdirSync(outDir, { recursive: true, mode: 0o700 });
  const archivePath = join(outDir, `code08-archive-${new Date().toISOString().replace(/[:.]/g, "-")}.enc`);
  if (existsSync(archivePath)) return fail(`refusing to overwrite ${archivePath}`);
  const work = mkdtempSync(join(tmpdir(), "code08-archive-"));
  try {
    const src = readSource(dbPath);
    const expected = {} as Proofs;
    for (const t of ARCHIVE_TABLES) expected[t] = proofOf(src.lines[t]);
    for (const t of ARCHIVE_TABLES) if (expected[t].rows !== src.counts[t]) return fail(`${t}: read ${expected[t].rows} rows but the table counts ${src.counts[t]}`);
    const plain = join(work, "plain.jsonl");
    const text = ARCHIVE_TABLES.flatMap((t) => src.lines[t]).join("\n");
    writeFileSync(plain, text, { mode: 0o600 });
    const written = await encryptFileHashed(plain, archivePath);
    rmSync(plain, { force: true });
    if (written.sha256 !== sha(text)) return fail("the encrypted file's plaintext digest differs from what was written", archivePath);
    opts.beforeVerify?.(archivePath);

    // Verify: decrypt, split by table, compare row count and checksum with the source read again (a second connection).
    const back = join(work, "back.jsonl");
    let read: { sha256: string };
    try { read = await decryptFileHashed(archivePath, back); } catch (e) { return fail(`the archive does not decrypt: ${(e as Error).message}`, archivePath); }
    if (read.sha256 !== written.sha256) return fail("the decrypted bytes differ from the bytes written", archivePath);
    const got = { coding_messages: [] as string[], coding_queued_messages: [] as string[] };
    for (const l of readFileSync(back, "utf8").split("\n")) {
      if (!l) continue;
      const t = (JSON.parse(l) as { t: TableName }).t;
      if (!(t in got)) return fail(`unknown table ${t} in the archive`, archivePath);
      got[t].push(l);
    }
    const again = readSource(dbPath);
    for (const t of ARCHIVE_TABLES) {
      const a = proofOf(got[t]); const b = proofOf(again.lines[t]);
      if (a.rows !== again.counts[t] || a.rows !== expected[t].rows) return fail(`${t}: row count mismatch (archive ${a.rows}, source now ${again.counts[t]}, source at write ${expected[t].rows})`, archivePath);
      if (a.sha256 !== b.sha256 || a.sha256 !== expected[t].sha256) return fail(`${t}: checksum mismatch between the archive and the source`, archivePath);
    }
    const manifestPath = `${archivePath}.manifest.json`;
    writeFileSync(manifestPath, JSON.stringify({ archive: archivePath.split("/").pop(), createdAt: new Date().toISOString(), tables: expected, note: NOT_RUN_NOTE }, null, 2), { mode: 0o600 });
    return { ok: true, archivePath, manifestPath, proofs: expected, reason: null };
  } catch (e) {
    return fail(`archive failed: ${(e as Error).message}`, archivePath);
  } finally { rmSync(work, { recursive: true, force: true }); }
}

export function format(r: ArchiveResult): string {
  if (!r.ok) return `CODE-08 archive FAILED (${NOT_RUN_NOTE}): ${r.reason}\nNo archive was kept. No source row was touched.`;
  const rows = ARCHIVE_TABLES.map((t) => `  ${t}: ${r.proofs![t].rows} rows, sha256 ${r.proofs![t].sha256}`);
  return [`CODE-08 archive verified (${NOT_RUN_NOTE})`, ...rows, `archive: ${r.archivePath}`, `manifest: ${r.manifestPath}`, "Counts and checksums matched after decrypting. No source row was touched."].join("\n");
}

if (import.meta.main) {
  const r = await writeArchive({ dbPath: process.argv[2] ?? "", outDir: process.argv[3] ?? "" });
  console.log(format(r));
  process.exit(r.ok ? 0 : 1);
}
