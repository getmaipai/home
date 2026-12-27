/** Private, disposable FTS cache for one person's one IMAP account. */
import { Database, type SQLQueryBindings } from "bun:sqlite";
import { chmodSync, existsSync, mkdirSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { fuzzyWordMatch, fuzzyWords } from "@/lib/fuzzyMatch";

export interface MailIndexKey { dataDir: string; personId: string; accountId: string }
export interface IndexedMail { uid: number; date: string; fromName: string; fromAddress: string; subject: string; unread: boolean; text: string }
export interface IndexedSearch { from?: string; subject?: string; text?: string; since?: string; before?: string; unread?: boolean }
export interface MailIndex { db: Database; close(): void; upsert(mail: IndexedMail): void; setUidValidity(value: number): void; }
export interface IndexedMailResult extends IndexedMail { corrections?: string[] }
const WINDOW_MS = 90 * 86400000;
const safe = (s: string) => s.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 80) || "x";
export function mailIndexPath(key: MailIndexKey): string { return join(key.dataDir, "mail-index", `${safe(key.personId)}-${safe(key.accountId)}.sqlite`); }
export function openMailIndex(key: MailIndexKey): MailIndex {
  const path = mailIndexPath(key); mkdirSync(join(key.dataDir, "mail-index"), { recursive: true, mode: 0o700 });
  const db = new Database(path); chmodSync(path, 0o600);
  db.exec("PRAGMA journal_mode=DELETE; CREATE TABLE IF NOT EXISTS state (key TEXT PRIMARY KEY, value TEXT NOT NULL); CREATE TABLE IF NOT EXISTS mail (uid INTEGER PRIMARY KEY, date TEXT NOT NULL, from_name TEXT NOT NULL, from_address TEXT NOT NULL, subject TEXT NOT NULL, unread INTEGER NOT NULL, text TEXT NOT NULL); CREATE VIRTUAL TABLE IF NOT EXISTS mail_fts USING fts5(from_name, from_address, subject, text, content='mail', content_rowid='uid', tokenize='unicode61 remove_diacritics 2'); CREATE VIRTUAL TABLE IF NOT EXISTS mail_fts_vocab USING fts5vocab(mail_fts,'row'); CREATE TRIGGER IF NOT EXISTS mail_ai AFTER INSERT ON mail BEGIN INSERT INTO mail_fts(rowid,from_name,from_address,subject,text) VALUES(new.uid,new.from_name,new.from_address,new.subject,new.text); END; CREATE TRIGGER IF NOT EXISTS mail_ad AFTER DELETE ON mail BEGIN INSERT INTO mail_fts(mail_fts,rowid,from_name,from_address,subject,text) VALUES('delete',old.uid,old.from_name,old.from_address,old.subject,old.text); END; CREATE TRIGGER IF NOT EXISTS mail_au AFTER UPDATE ON mail BEGIN INSERT INTO mail_fts(mail_fts,rowid,from_name,from_address,subject,text) VALUES('delete',old.uid,old.from_name,old.from_address,old.subject,old.text); INSERT INTO mail_fts(rowid,from_name,from_address,subject,text) VALUES(new.uid,new.from_name,new.from_address,new.subject,new.text); END;");
  db.query("DELETE FROM mail WHERE date < ?").run(new Date(Date.now() - WINDOW_MS).toISOString());
  return { db, close: () => db.close(), upsert(mail) { db.query("INSERT INTO mail(uid,date,from_name,from_address,subject,unread,text) VALUES(?,?,?,?,?,?,?) ON CONFLICT(uid) DO UPDATE SET date=excluded.date,from_name=excluded.from_name,from_address=excluded.from_address,subject=excluded.subject,unread=excluded.unread,text=excluded.text").run(mail.uid, mail.date, mail.fromName, mail.fromAddress, mail.subject, mail.unread ? 1 : 0, mail.text.slice(0, 4000)); }, setUidValidity(value) { const prev = db.query("SELECT value FROM state WHERE key='uidvalidity'").get() as { value: string } | null; if (prev && prev.value !== String(value)) db.exec("DELETE FROM mail;"); db.query("INSERT INTO state(key,value) VALUES('uidvalidity',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(String(value)); } };
}
export function deleteMailIndex(key: MailIndexKey): void { const path = mailIndexPath(key); for (const suffix of ["", "-journal", "-wal", "-shm"]) if (existsSync(path + suffix)) unlinkSync(path + suffix); }
export function searchMailIndex(index: MailIndex, query: IndexedSearch): { rows: IndexedMailResult[]; corrections: string[] } {
  const corrections = new Map<string,string>(); const words = fuzzyWords(query.text ?? "");
  const vocab = index.db.query("SELECT term FROM mail_fts_vocab").all() as { term: string }[];
  const terms = new Set(vocab.map(x => x.term));
  const corrected = words.map(word => { if (terms.has(word)) return word; const candidate = vocab.find(x => fuzzyWordMatch(word,x.term))?.term; if (candidate) { corrections.set(word,candidate); return candidate; } return word; });
  const expr = corrected.length ? corrected.map(w => `"${w.replaceAll('"','')}"`).join(" AND ") : "";
  const clauses = ["1=1"]; const args: SQLQueryBindings[] = [];
  if (query.from) { clauses.push("(lower(from_name) LIKE ? OR lower(from_address) LIKE ?)"); const v=`%${query.from.toLowerCase()}%`; args.push(v,v); }
  if (query.subject) { clauses.push("lower(subject) LIKE ?"); args.push(`%${query.subject.toLowerCase()}%`); }
  if (query.since) { clauses.push("date >= ?"); args.push(query.since); } if (query.before) { clauses.push("date < ?"); args.push(query.before); }
  if (query.unread) clauses.push("unread=1"); if (expr) { clauses.push("uid IN (SELECT rowid FROM mail_fts WHERE mail_fts MATCH ?)"); args.push(expr); }
  const rows = index.db.query(`SELECT uid,date,from_name AS fromName,from_address AS fromAddress,subject,unread,text FROM mail WHERE ${clauses.join(" AND ")} ORDER BY date DESC,uid DESC LIMIT 50`).all(...args) as Array<Omit<IndexedMail,"unread"> & { unread: number }>;
  return { rows: rows.map(r => ({ ...r, unread: !!r.unread, ...(corrections.size ? { corrections: [...corrections].map(([a,b])=>`${a} → ${b}`) } : {}) })), corrections: [...corrections].map(([a,b])=>`${a} → ${b}`) };
}
