import { describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { format, writeArchive } from "../../scripts/code08-archive";
import { decryptFile } from "@/lib/backupCrypto";

// CODE-08 prep: synthetic copy only, built here in a temp folder. Not run on live-shaped data.
function build(): { path: string; dir: string; out: string } {
  const dir = mkdtempSync(join(tmpdir(), "code08-arc-"));
  const path = join(dir, "copy.db");
  const db = new Database(path);
  db.exec(`CREATE TABLE coding_messages (id TEXT PRIMARY KEY, session_id TEXT, person_id TEXT, seq INTEGER, role TEXT, parts TEXT, created_at TEXT, hlc TEXT);
    CREATE TABLE coding_queued_messages (id TEXT PRIMARY KEY, session_id TEXT, person_id TEXT, position INTEGER, text TEXT, created_at TEXT);`);
  for (let i = 1; i <= 5; i++) db.run("INSERT INTO coding_messages VALUES (?,?,?,?,?,?,?,?)", [`m${i}`, "s1", "sage", i, i % 2 ? "user" : "agent", JSON.stringify([{ type: "text", text: `secret-line-${i}` }]), "2026-12-01T00:00:00Z", `h${i}`]);
  for (let i = 1; i <= 2; i++) db.run("INSERT INTO coding_queued_messages VALUES (?,?,?,?,?,?)", [`q${i}`, "s1", "sage", i, `queued ${i}`, "2026-12-01T00:00:00Z"]);
  db.close();
  return { path, dir, out: join(dir, "out") };
}
const count = (path: string, t: string) => { const d = new Database(path, { readonly: true }); const n = (d.query(`SELECT COUNT(*) n FROM ${t}`).get() as { n: number }).n; d.close(); return n; };

describe("code08 archive writer (synthetic data)", () => {
  test("writes an encrypted archive whose counts and checksums verify, and leaves the source alone", async () => {
    const { path, dir, out } = build();
    const before = await Bun.file(path).arrayBuffer();
    const r = await writeArchive({ dbPath: path, outDir: out });
    expect(r.ok).toBe(true);
    expect(r.proofs!.coding_messages.rows).toBe(5);
    expect(r.proofs!.coding_queued_messages.rows).toBe(2);
    expect(format(r)).toContain("not run on live-shaped data");
    // Encrypted: the plaintext never appears in the file, and the file round-trips with the backup key.
    expect(readFileSync(r.archivePath!).includes("secret-line-3")).toBe(false);
    const back = join(dir, "back.jsonl");
    await decryptFile(r.archivePath!, back);
    expect(readFileSync(back, "utf8")).toContain("secret-line-3");
    expect(readFileSync(r.manifestPath!, "utf8")).not.toContain("secret-line");
    expect(Buffer.compare(Buffer.from(before), Buffer.from(await Bun.file(path).arrayBuffer()))).toBe(0);
    expect(count(path, "coding_messages")).toBe(5);
    rmSync(dir, { recursive: true });
  });
  test("a source row changed after the write (same count) is a checksum mismatch: failure, no archive kept", async () => {
    const { path, dir, out } = build();
    const r = await writeArchive({ dbPath: path, outDir: out, beforeVerify: () => { const d = new Database(path); d.run("UPDATE coding_messages SET parts='[]' WHERE id='m3'"); d.close(); } });
    expect(r.ok).toBe(false);
    expect(r.reason).toContain("checksum mismatch");
    expect(format(r)).toContain("FAILED");
    expect(readdirSync(out)).toEqual([]);
    rmSync(dir, { recursive: true });
  });
  test("a source row removed after the write is a row-count mismatch", async () => {
    const { path, dir, out } = build();
    const r = await writeArchive({ dbPath: path, outDir: out, beforeVerify: () => { const d = new Database(path); d.run("DELETE FROM coding_queued_messages WHERE id='q2'"); d.close(); } });
    expect(r.ok).toBe(false);
    expect(r.reason).toContain("row count mismatch");
    expect(readdirSync(out)).toEqual([]);
    rmSync(dir, { recursive: true });
  });
  test("a tampered archive does not decrypt and is refused", async () => {
    const { path, dir, out } = build();
    const r = await writeArchive({ dbPath: path, outDir: out, beforeVerify: (p) => { const b = readFileSync(p); b[b.length - 1] = (b[b.length - 1] ?? 0) ^ 1; require("node:fs").writeFileSync(p, b); } });
    expect(r.ok).toBe(false);
    expect(r.reason).toContain("does not decrypt");
    expect(readdirSync(out)).toEqual([]);
    rmSync(dir, { recursive: true });
  });
  test("refuses the installed hub's folder, a missing path and an empty path", async () => {
    const live = mkdtempSync(join(tmpdir(), "code08-live-"));
    const env = { MAIPAI_LIVE_INSTALL_ROOT: live };
    expect((await writeArchive({ dbPath: join(live, "data", "x.db"), outDir: join(tmpdir(), "code08-never"), env })).reason).toContain("inside the installed hub");
    const { path, dir } = build();
    expect((await writeArchive({ dbPath: path, outDir: join(live, "out"), env })).reason).toContain("inside the installed hub");
    expect((await writeArchive({ dbPath: "", outDir: "x" })).ok).toBe(false);
    expect(existsSync(join(live, "out"))).toBe(false);
    rmSync(dir, { recursive: true }); rmSync(live, { recursive: true });
  });
});
