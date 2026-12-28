/** Private, disposable FTS cache for one person's one IMAP account. */
import { Database, type SQLQueryBindings } from "bun:sqlite";
import { chmodSync, existsSync, readdirSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { fuzzyWordMatch, fuzzyWords } from "@/lib/fuzzyMatch";
import { makeDir } from "@/lib/classFolders";
import type { ImapLike, ImapFetchedMessage } from "./imap";
import { pickTextPart } from "./imap";
import { HEADER_FIELDS, parseHeaderBlock } from "./mailHeaders";

export interface MailIndexKey { dataDir: string; personId: string; accountId: string }
export interface IndexedMail { uid: number; date: string; fromName: string; fromAddress: string; toAddresses?: string; subject: string; unread: boolean; text: string; messageId?: string; listId?: string; listUnsubscribe?: string; listUnsubscribePost?: string; authResults?: string }
export interface IndexedSearch { from?: string; subject?: string; text?: string; since?: string; before?: string; unread?: boolean }
export interface MailIndex { db: Database; close(): void; upsert(mail: IndexedMail): void; setUidValidity(value: number): void; }
export interface IndexedMailResult extends IndexedMail { corrections?: string[]; partialMatch?: boolean }
const WINDOW_MS = 90 * 86400000;
// A 90-day mailbox can still contain millions of messages. Keep the disposable cache finite.
export const MAX_INDEX_ROWS = 10_000;
const SEARCH_CANDIDATE_LIMIT = MAX_INDEX_ROWS;
const safe = (s: string) => s.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 80) || "x";
export function mailIndexPath(key: MailIndexKey): string { return join(key.dataDir, "mail-index", `${safe(key.personId)}-${safe(key.accountId)}.sqlite`); }
export function openMailIndex(key: MailIndexKey): MailIndex {
  const path = mailIndexPath(key); makeDir(join(key.dataDir, "mail-index"), { recursive: true, mode: 0o700 });
  const db = new Database(path); chmodSync(path, 0o600);
  db.exec("PRAGMA journal_mode=DELETE; CREATE TABLE IF NOT EXISTS state (key TEXT PRIMARY KEY, value TEXT NOT NULL); CREATE TABLE IF NOT EXISTS mail (uid INTEGER PRIMARY KEY, date TEXT NOT NULL, from_name TEXT NOT NULL, from_address TEXT NOT NULL, subject TEXT NOT NULL, unread INTEGER NOT NULL, text TEXT NOT NULL, message_id TEXT NOT NULL DEFAULT '', body_part TEXT NOT NULL DEFAULT '', body_subtype TEXT NOT NULL DEFAULT '', list_id TEXT NOT NULL DEFAULT '', list_unsubscribe TEXT NOT NULL DEFAULT '', list_unsubscribe_post TEXT NOT NULL DEFAULT '', auth_results TEXT NOT NULL DEFAULT '', list_checked INTEGER NOT NULL DEFAULT 0); CREATE VIRTUAL TABLE IF NOT EXISTS mail_fts USING fts5(from_name, from_address, subject, text, content='mail', content_rowid='uid', tokenize='unicode61 remove_diacritics 2'); CREATE VIRTUAL TABLE IF NOT EXISTS mail_fts_vocab USING fts5vocab(mail_fts,'row'); CREATE TRIGGER IF NOT EXISTS mail_ai AFTER INSERT ON mail BEGIN INSERT INTO mail_fts(rowid,from_name,from_address,subject,text) VALUES(new.uid,new.from_name,new.from_address,new.subject,new.text); END; CREATE TRIGGER IF NOT EXISTS mail_ad AFTER DELETE ON mail BEGIN INSERT INTO mail_fts(mail_fts,rowid,from_name,from_address,subject,text) VALUES('delete',old.uid,old.from_name,old.from_address,old.subject,old.text); END; CREATE TRIGGER IF NOT EXISTS mail_au AFTER UPDATE ON mail BEGIN INSERT INTO mail_fts(mail_fts,rowid,from_name,from_address,subject,text) VALUES('delete',old.uid,old.from_name,old.from_address,old.subject,old.text); INSERT INTO mail_fts(rowid,from_name,from_address,subject,text) VALUES(new.uid,new.from_name,new.from_address,new.subject,new.text); END;");
  const columns = (db.query("PRAGMA table_info(mail)").all() as Array<{ name: string }>).map(c => c.name);
  if (!columns.includes("message_id")) db.exec("ALTER TABLE mail ADD COLUMN message_id TEXT NOT NULL DEFAULT ''");
  if (!columns.includes("body_part")) db.exec("ALTER TABLE mail ADD COLUMN body_part TEXT NOT NULL DEFAULT ''");
  if (!columns.includes("body_subtype")) db.exec("ALTER TABLE mail ADD COLUMN body_subtype TEXT NOT NULL DEFAULT ''");
  for (const name of ["list_id", "list_unsubscribe", "list_unsubscribe_post", "auth_results"] as const) if (!columns.includes(name)) db.exec(`ALTER TABLE mail ADD COLUMN ${name} TEXT NOT NULL DEFAULT ''`);
  if (!columns.includes("list_checked")) db.exec("ALTER TABLE mail ADD COLUMN list_checked INTEGER NOT NULL DEFAULT 0");
  if (!columns.includes("to_addresses")) db.exec("ALTER TABLE mail ADD COLUMN to_addresses TEXT NOT NULL DEFAULT ''");
  if (!(db.query("PRAGMA table_info(mail)").all() as Array<{ name: string }>).some(c => c.name === "message_id")) db.exec("ALTER TABLE mail ADD COLUMN message_id TEXT NOT NULL DEFAULT ''");
  db.query("DELETE FROM mail WHERE date < ?").run(new Date(Date.now() - WINDOW_MS).toISOString());
  db.query("DELETE FROM mail WHERE uid NOT IN (SELECT uid FROM mail ORDER BY date DESC,uid DESC LIMIT ?)").run(MAX_INDEX_ROWS);
  let rowCount = (db.query("SELECT count(*) AS n FROM mail").get() as { n: number }).n;
  return { db, close: () => db.close(), upsert(mail) { const exists = db.query("SELECT 1 AS present FROM mail WHERE uid=?").get(mail.uid); if (!exists && rowCount >= MAX_INDEX_ROWS) { db.query("DELETE FROM mail WHERE uid=(SELECT uid FROM mail ORDER BY date ASC,uid ASC LIMIT 1)").run(); rowCount--; } db.query("INSERT INTO mail(uid,date,from_name,from_address,to_addresses,subject,unread,text,message_id,list_id,list_unsubscribe,list_unsubscribe_post,auth_results) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(uid) DO UPDATE SET date=excluded.date,from_name=excluded.from_name,from_address=excluded.from_address,to_addresses=excluded.to_addresses,subject=excluded.subject,unread=excluded.unread,text=CASE WHEN excluded.text='' THEN mail.text ELSE excluded.text END,message_id=excluded.message_id,list_id=excluded.list_id,list_unsubscribe=excluded.list_unsubscribe,list_unsubscribe_post=excluded.list_unsubscribe_post,auth_results=excluded.auth_results").run(mail.uid, mail.date, mail.fromName, mail.fromAddress, mail.toAddresses ?? "", mail.subject, mail.unread ? 1 : 0, mail.text.slice(0, 4000), mail.messageId ?? "", mail.listId ?? "", mail.listUnsubscribe ?? "", mail.listUnsubscribePost ?? "", mail.authResults ?? ""); if (!exists) rowCount++; }, setUidValidity(value) { const prev = db.query("SELECT value FROM state WHERE key='uidvalidity'").get() as { value: string } | null; if (prev && prev.value !== String(value)) { db.exec("DELETE FROM mail;"); rowCount = 0; } db.query("INSERT INTO state(key,value) VALUES('uidvalidity',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(String(value)); } };
}
export function mailIndexComplete(index: MailIndex): boolean { return (index.db.query("SELECT value FROM state WHERE key='headers_complete'").get() as { value: string } | null)?.value === "1"; }
export function mailIndexTextComplete(index: MailIndex): boolean { return (index.db.query("SELECT value FROM state WHERE key='complete'").get() as { value: string } | null)?.value === "1"; }
export interface MailingListRow { address: string; name: string; count: number; newestDate: string; listUnsubscribe: string; listUnsubscribePost: string; authResults: string }
export function listMailingLists(index: MailIndex): MailingListRow[] {
  const senders = index.db.query("SELECT lower(from_address) AS address,count(*) AS count,max(date) AS newestDate FROM mail WHERE list_unsubscribe<>'' AND from_address<>'' GROUP BY lower(from_address)").all() as Array<{ address: string; count: number; newestDate: string }>;
  const rows = senders.flatMap(sender => {
    const newest = index.db.query("SELECT from_name AS name,list_unsubscribe AS listUnsubscribe,list_unsubscribe_post AS listUnsubscribePost,auth_results AS authResults FROM mail WHERE lower(from_address)=? AND list_unsubscribe<>'' ORDER BY date DESC,uid DESC LIMIT 1").get(sender.address) as Omit<MailingListRow, "address" | "count" | "newestDate"> | null;
    return newest ? [{ ...sender, ...newest }] : [];
  });
  return rows.sort((a, b) => b.count - a.count || a.address.localeCompare(b.address));
}
export interface MailIndexSyncResult { complete: boolean; indexed: number }
const BATCH_SIZE = 500;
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
/** Syncs the private 90-day index, making headers usable before incrementally adding text. */
export async function syncMailIndex(index: MailIndex, client: ImapLike, options: { timeBudgetMs?: number; now?: Date } = {}): Promise<MailIndexSyncResult> {
  const started = Date.now(); const budget = options.timeBudgetMs ?? Number.POSITIVE_INFINITY;
  const cutoff = new Date((options.now ?? new Date()).getTime() - WINDOW_MS);
  const lock = await client.getMailboxLock("INBOX");
  try {
    const state = (key: string) => index.db.query("SELECT value FROM state WHERE key=?").get(key) as { value: string } | null;
    const uidValidity = Number((client as unknown as { mailbox?: { uidValidity?: number } }).mailbox?.uidValidity ?? 0);
    if (uidValidity) index.setUidValidity(uidValidity);
    index.db.query("DELETE FROM mail WHERE date < ?").run(cutoff.toISOString());
    const all = [...new Set(await client.search("INBOX", { since: cutoff }, { all: true }))].sort((a, b) => b - a).slice(0, MAX_INDEX_ROWS);
    const existing = new Set((index.db.query("SELECT uid FROM mail").all() as Array<{ uid: number }>).map(r => r.uid));
    const current = new Set(all);
    for (const uid of existing) if (!current.has(uid)) index.db.query("DELETE FROM mail WHERE uid=?").run(uid);
    let todo = [...all].filter(uid => !existing.has(uid));
    todo.sort((a, b) => b - a);
    let indexed = 0;
    if (todo.length) index.db.query("INSERT INTO state(key,value) VALUES('complete','0') ON CONFLICT(key) DO UPDATE SET value='0'").run();
    {
    const cached = [...existing].filter(uid => current.has(uid) && Boolean(index.db.query("SELECT 1 AS present FROM mail WHERE uid=? AND list_checked=0").get(uid)));
      for (let i = 0; i < cached.length; i += BATCH_SIZE) {
        if (Date.now() - started >= budget) return { complete: false, indexed };
        const batch = cached.slice(i, i + BATCH_SIZE);
        const fetched = await client.fetch("INBOX", batch, ["FLAGS", `BODY.PEEK[HEADER.FIELDS (${HEADER_FIELDS.join(" ")})]`], { uid: true });
        for (const [uid, msg] of fetched) {
          const raw = msg.headers?.toString() ?? "";
          const rec = await parseHeaderBlock(raw, String(uid), "");
          index.db.query("UPDATE mail SET unread=?,list_id=?,list_unsubscribe=?,list_unsubscribe_post=?,auth_results=?,list_checked=1 WHERE uid=?").run(msg.flags?.some(f => f.toUpperCase().includes("SEEN")) ? 0 : 1, rec.headers.listId ?? "", rec.headers.listUnsubscribe ?? "", rec.headers.listUnsubscribePost ?? "", rec.headers.authResults ?? "", uid);
        }
      }
    // Read flags change on the server after a message is indexed.
    const known = [...existing].filter(uid => current.has(uid) && !cached.includes(uid));
      for (let i = 0; i < known.length; i += BATCH_SIZE) {
        if (Date.now() - started >= budget) return { complete: false, indexed };
        const fetched = await client.fetch("INBOX", known.slice(i, i + BATCH_SIZE), ["FLAGS"], { uid: true });
        for (const [uid, msg] of fetched) index.db.query("UPDATE mail SET unread=? WHERE uid=?").run(msg.flags?.some(f => f.toUpperCase().includes("SEEN")) ? 0 : 1, uid);
      }
    }
    for (let i = 0; i < todo.length; i += BATCH_SIZE) {
      if (Date.now() - started >= budget) return { complete: false, indexed };
      const batch = todo.slice(i, i + BATCH_SIZE);
      const fetched = await client.fetch("INBOX", batch, ["ENVELOPE", "FLAGS", `BODY.PEEK[HEADER.FIELDS (${HEADER_FIELDS.join(" ")})]`], { uid: true });
      for (const uid of batch) {
        const msg = fetched.get(uid); if (!msg) continue;
        const date = dateOf(msg.envelope?.date); if (!Number.isFinite(date.getTime()) || date < cutoff) continue;
        const sender = senderOf(msg);
        const raw = msg.headers?.toString() ?? "";
        const rec = await parseHeaderBlock(raw, String(uid), "");
        index.upsert({ uid, date: date.toISOString(), fromName: sender.name, fromAddress: sender.address, toAddresses: rec.headers.to, subject: typeof msg.envelope?.subject === "string" ? msg.envelope.subject : "", unread: !msg.flags?.some(f => f.toUpperCase().includes("SEEN")), text: "", messageId: typeof msg.envelope?.messageId === "string" ? msg.envelope.messageId : undefined, listId: rec.headers.listId, listUnsubscribe: rec.headers.listUnsubscribe, listUnsubscribePost: rec.headers.listUnsubscribePost, authResults: rec.headers.authResults });
        index.db.query("UPDATE mail SET list_checked=1 WHERE uid=?").run(uid); indexed++;
      }
    }
    index.db.query("INSERT INTO state(key,value) VALUES('headers_complete','1') ON CONFLICT(key) DO UPDATE SET value='1'").run();
    console.info(`[mail-index] phase=headers rows=${indexed} total=${all.length} rows_per_second=${(indexed / Math.max((Date.now() - started) / 1000, 0.001)).toFixed(1)}`);
    const pending = index.db.query("SELECT uid,body_part FROM mail WHERE text='' ORDER BY date DESC,uid DESC").all() as Array<{ uid: number; body_part: string }>;
    // Fetch BODYSTRUCTURE for pending headers once, then fetch each MIME part for many UIDs at once.
    const needsStructure = pending.filter(x => !x.body_part);
    for (let i = 0; i < needsStructure.length; i += BATCH_SIZE) {
      if (Date.now() - started >= budget) return { complete: false, indexed };
      const batch = needsStructure.slice(i, i + BATCH_SIZE).map(x => x.uid);
      const fetched = await client.fetch("INBOX", batch, ["BODYSTRUCTURE"], { uid: true });
      for (const uid of batch) { const part = pickTextPart(fetched.get(uid)?.bodyStructure); if (part) index.db.query("UPDATE mail SET body_part=?,body_subtype=? WHERE uid=?").run(part.part, part.subtype, uid); else index.db.query("UPDATE mail SET text=' ' WHERE uid=?").run(uid); }
    }
    const parts = index.db.query("SELECT DISTINCT body_part FROM mail WHERE text='' AND body_part<>''").all() as Array<{ body_part: string }>;
    let bodyIndexed = 0;
    for (const { body_part: part } of parts) {
      const uids = (index.db.query("SELECT uid FROM mail WHERE text='' AND body_part=? ORDER BY date DESC,uid DESC").all(part) as Array<{ uid: number }>).map(x => x.uid);
      for (let i = 0; i < uids.length; i += BATCH_SIZE) {
        if (Date.now() - started >= budget) return { complete: false, indexed };
        const batch = uids.slice(i, i + BATCH_SIZE);
        const fetched = await client.fetch("INBOX", batch, [`BODY:${part}:4000`], { uid: true });
        for (const uid of batch) { const raw = fetched.get(uid)?.bodyParts?.get(part); if (!raw) continue; const subtype = (index.db.query("SELECT body_subtype FROM mail WHERE uid=?").get(uid) as { body_subtype: string }).body_subtype; const body = raw.toString("utf8"); const text = (subtype === "html" ? stripHtml(body) : body).slice(0, 4000); index.db.query("UPDATE mail SET text=? WHERE uid=?").run(text || " ", uid); bodyIndexed++; }
      }
    }
    const incomplete = (index.db.query("SELECT count(*) AS n FROM mail WHERE text='' ").get() as { n: number }).n > 0;
    index.db.query("INSERT INTO state(key,value) VALUES('complete',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(incomplete ? "0" : "1");
    console.info(`[mail-index] phase=bodies rows=${bodyIndexed} total=${all.length} complete=${!incomplete} rows_per_second=${(bodyIndexed / Math.max((Date.now() - started) / 1000, 0.001)).toFixed(1)}`);
    return { complete: !incomplete, indexed: indexed + bodyIndexed };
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
export function searchMailIndex(index: MailIndex, query: IndexedSearch): { rows: IndexedMailResult[]; corrections: string[]; newestSenderDate?: string } {
  const corrections = new Map<string,string>(); const words = [...fuzzyWords(query.from ?? ""), ...fuzzyWords(query.subject ?? ""), ...fuzzyWords(query.text ?? "")];
  const vocab = index.db.query("SELECT term FROM mail_fts_vocab").all() as { term: string }[];
  const terms = new Set(vocab.map(x => x.term));
  const corrected = words.map(word => {
    if (terms.has(word)) return word;
    const candidate = vocab.find(x => fuzzyWordMatch(word, x.term))?.term;
    if (candidate) { corrections.set(word, candidate); return candidate; }
    return word;
  });
  const fromWords = fuzzyWords(query.from ?? "").map((_, i) => corrected[i]!);
  const subjectStart = fromWords.length;
  const subjectWords = fuzzyWords(query.subject ?? "").map((_, i) => corrected[subjectStart + i]!);
  const textStart = subjectStart + subjectWords.length;
  const textWords = fuzzyWords(query.text ?? "").map((word, i) => corrected[textStart + i] !== word ? corrected[textStart + i]! : terms.has(word) ? word : "");
  const clauses = ["1=1"]; const args: SQLQueryBindings[] = [];
  if (query.from) { for (const word of fromWords) { clauses.push("(lower(from_name) LIKE ? OR lower(from_address) LIKE ?)"); const v = `%${word.toLowerCase()}%`; args.push(v, v); } }
  if (query.subject) { for (const word of subjectWords) { clauses.push("lower(subject) LIKE ?"); args.push(`%${word.toLowerCase()}%`); } }
  if (query.since) { clauses.push("date >= ?"); args.push(query.since); } if (query.before) { clauses.push("date < ?"); args.push(query.before); }
  if (query.unread) clauses.push("unread=1");
  const activeTextWords = textWords.filter(Boolean);
  const minTextMatches = activeTextWords.length ? (query.from || query.subject ? Math.max(1, Math.ceil(activeTextWords.length / 2)) : (activeTextWords.length === 1 ? 1 : 2)) : 0;
  const matchExpr = (ws: string[]) => ws.filter(Boolean).map(w => `\"${w.replaceAll('"','')}\"`).join(" OR ");
  if (textWords.some(Boolean)) { clauses.push("uid IN (SELECT rowid FROM mail_fts WHERE mail_fts MATCH ?)"); args.push(matchExpr(textWords)); }
  const pool = index.db.query(`SELECT uid,date,from_name AS fromName,from_address AS fromAddress,subject,unread,text FROM mail WHERE ${clauses.join(" AND ")} ORDER BY date DESC,uid DESC LIMIT ${SEARCH_CANDIDATE_LIMIT}`).all(...args) as Array<Omit<IndexedMail,"unread"> & { unread: number }>;
  const matched = activeTextWords.length ? pool.filter(r => activeTextWords.filter(word => index.db.query("SELECT 1 AS ok FROM mail_fts WHERE rowid=? AND mail_fts MATCH ?").get(r.uid, `\"${word.replaceAll('"','')}\"`)).length >= minTextMatches) : pool;
  const rows = matched.slice(0, 50).map(r => {
    const foundWords = activeTextWords.filter(word => index.db.query("SELECT 1 AS ok FROM mail_fts WHERE rowid=? AND mail_fts MATCH ?").get(r.uid, `\"${word.replaceAll('"','')}\"`));
    return { ...r, unread: !!r.unread, ...(foundWords.length < activeTextWords.length ? { partialMatch: true } : {}), ...(corrections.size ? { corrections: [...corrections].map(([a,b])=>`${a} → ${b}`) } : {}) };
  });
  let newestSenderDate: string | undefined;
  if (query.from) {
    const senderClauses = fromWords.map(() => "uid IN (SELECT rowid FROM mail_fts WHERE mail_fts MATCH ?)");
    const senderDate = index.db.query(`SELECT max(date) AS date FROM mail WHERE 1=1 ${senderClauses.map(c => `AND ${c}`).join(" ")}`).get(...fromWords.map(w => `\"${w.replaceAll('"','')}\"`)) as { date?: string } | null;
    newestSenderDate = senderDate?.date;
  }
  return { rows, corrections: [...corrections].map(([a,b])=>`${a} → ${b}`), ...(newestSenderDate ? { newestSenderDate } : {}) };
}
