/** Private, disposable FTS cache for one person's one IMAP account. */
import { Database, type SQLQueryBindings } from "bun:sqlite";
import { chmodSync, existsSync, mkdirSync, readdirSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { fuzzyWordMatch, fuzzyWords } from "@/lib/fuzzyMatch";
import type { ImapLike, ImapFetchedMessage } from "./imap";
import { pickTextPart } from "./imap";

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
export function mailIndexComplete(index: MailIndex): boolean { return (index.db.query("SELECT value FROM state WHERE key='complete'").get() as { value: string } | null)?.value === "1"; }
export interface MailIndexSyncResult { complete: boolean; indexed: number }
const BATCH_SIZE = 200;
const stripHtml = (s: string) => s.replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>/gi, " ").replace(/<style\b[^>]*>[\s\S]*?<\/style\s*>/gi, " ").replace(/<[^>]*>/g, " ").replace(/&nbsp;|&#160;/gi, " ").replace(/&amp;/gi, "&").replace(/&lt;/gi, "<").replace(/&gt;/gi, ">").replace(/&quot;/gi, '"').replace(/&#39;|&apos;/gi, "'").replace(/\s+/g, " ").trim();
const dateOf = (v: unknown): Date => v instanceof Date ? v : new Date(v as string | number);
function senderOf(message: ImapFetchedMessage): { name: string; address: string } {
  const raw = message.envelope?.from;
  const first = Array.isArray(raw) ? raw[0] : raw;
  if (first && typeof first === "object") {
    const f = first as { name?: unknown; address?: unknown };
    return { name: typeof f.name === "string" ? f.name : "", address: typeof f.address === "string" ? f.address : "" };
  }
  return { name: "", address: typeof first === "string" ? first : "" };
}
/** Syncs the private 90-day index. The budget is checked only between 200-UID fetch batches. */
export async function syncMailIndex(index: MailIndex, client: ImapLike, options: { timeBudgetMs?: number; now?: Date } = {}): Promise<MailIndexSyncResult> {
  const started = Date.now(); const budget = options.timeBudgetMs ?? Number.POSITIVE_INFINITY;
  const cutoff = new Date((options.now ?? new Date()).getTime() - WINDOW_MS);
  const lock = await client.getMailboxLock("INBOX");
  try {
    const state = (key: string) => index.db.query("SELECT value FROM state WHERE key=?").get(key) as { value: string } | null;
    const uidValidity = Number((client as unknown as { mailbox?: { uidValidity?: number } }).mailbox?.uidValidity ?? 0);
    if (uidValidity) index.setUidValidity(uidValidity);
    index.db.query("DELETE FROM mail WHERE date < ?").run(cutoff.toISOString());
    const firstRun = state("complete")?.value !== "1";
    const all = await client.search("INBOX", { since: cutoff }, { all: true });
    const existing = new Set((index.db.query("SELECT uid FROM mail").all() as Array<{ uid: number }>).map(r => r.uid));
    const current = new Set(all);
    for (const uid of existing) if (!current.has(uid)) index.db.query("DELETE FROM mail WHERE uid=?").run(uid);
    let todo = firstRun ? [...all] : [...all].filter(uid => !existing.has(uid));
    todo.sort((a, b) => b - a);
    let indexed = 0;
    if (!firstRun) {
      // Refresh flags for cached messages, without downloading bodies again.
      const cached = [...existing].filter(uid => current.has(uid));
      for (let i = 0; i < cached.length; i += BATCH_SIZE) {
        if (Date.now() - started >= budget) return { complete: false, indexed };
        const fetched = await client.fetch("INBOX", cached.slice(i, i + BATCH_SIZE), ["FLAGS"], { uid: true });
        for (const [uid, msg] of fetched) index.db.query("UPDATE mail SET unread=? WHERE uid=?").run(msg.flags?.some(f => f.toUpperCase().includes("SEEN")) ? 0 : 1, uid);
      }
    }
    for (let i = 0; i < todo.length; i += BATCH_SIZE) {
      if (Date.now() - started >= budget) return { complete: false, indexed };
      const batch = todo.slice(i, i + BATCH_SIZE);
      const fetched = await client.fetch("INBOX", batch, ["ENVELOPE", "FLAGS", "BODYSTRUCTURE"], { uid: true });
      for (const uid of batch) {
        const msg = fetched.get(uid); if (!msg) continue;
        const date = dateOf(msg.envelope?.date); if (!Number.isFinite(date.getTime()) || date < cutoff) continue;
        const sender = senderOf(msg); let text = "";
        try { const part = pickTextPart(msg.bodyStructure); if (part) { const downloaded = await client.download("INBOX", uid, part.part, { maxBytes: 20000 }); text = (part.subtype === "html" ? stripHtml(downloaded.content.toString("utf8")) : downloaded.content.toString("utf8")).slice(0, 4000); } } catch { /* body text is optional */ }
        index.upsert({ uid, date: date.toISOString(), fromName: sender.name, fromAddress: sender.address, subject: typeof msg.envelope?.subject === "string" ? msg.envelope.subject : "", unread: !msg.flags?.some(f => f.toUpperCase().includes("SEEN")), text }); indexed++;
      }
    }
    index.db.query("INSERT INTO state(key,value) VALUES('complete','1') ON CONFLICT(key) DO UPDATE SET value='1'").run();
    return { complete: true, indexed };
  } finally { (lock as { release?: () => void } | undefined)?.release?.(); }
}
export function deleteMailIndex(key: MailIndexKey): void { const path = mailIndexPath(key); for (const suffix of ["", "-journal", "-wal", "-shm"]) if (existsSync(path + suffix)) unlinkSync(path + suffix); }
/** Removes every account's disposable copy belonging to a person. */
export function deletePersonMailIndexes(dataDir: string, personId: string): void {
  const dir = join(dataDir, "mail-index");
  const prefix = `${safe(personId)}-`;
  if (!existsSync(dir)) return;
  for (const name of readdirSync(dir)) if (name.startsWith(prefix) && name.endsWith(".sqlite")) deleteMailIndex({ dataDir, personId, accountId: name.slice(prefix.length, -".sqlite".length) });
}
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
