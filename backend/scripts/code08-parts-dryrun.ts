// CODE-08 step 2 dry run. Copies a dev database (never the live data directory), maps every coding message into conversation_turn_parts IN THE COPY ONLY,
// runs the shadow compare and prints counts plus checksums. Run it twice on the same copy: the second run must change nothing.
//   bun run scripts/code08-parts-dryrun.ts <source hub.db> <copy dir>
// The app has no write path to conversation_turn_parts; this script is the only writer and it only ever opens the copy.
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, realpathSync } from "node:fs";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";

const [srcArg, dirArg] = process.argv.slice(2);
if (!srcArg || !dirArg) { console.error("usage: bun run scripts/code08-parts-dryrun.ts <source hub.db> <copy dir>"); process.exit(2); }
const src = realpathSync(resolve(srcArg));
const copyDir = resolve(dirArg);
const LIVE_MARKERS = ["/usr/local/maipai-home", "/Library/Application Support/maipai"];
if (LIVE_MARKERS.some((m) => src.includes(m) || copyDir.includes(m))) { console.error("refused: that path is the live hub's data. Use a backup or dev database."); process.exit(2); }
mkdirSync(copyDir, { recursive: true });
const copyDb = join(copyDir, "hub.db");
if (!existsSync(copyDb)) {
  const r = spawnSync("sqlite3", [src, `.backup '${copyDb.replace(/'/g, "''")}'`], { encoding: "utf8" });
  if (r.status !== 0) { console.error(`copy failed: ${r.stderr}`); process.exit(1); }
  console.log(`copied ${src} -> ${copyDb}`);
} else console.log(`reusing the copy at ${copyDb}`);
process.env.MAIPAI_DATA_DIR = copyDir;

const { db, sqlite } = await import("@/db");
const { codingMessages, codingSessions, conversationTurns, conversationTurnParts, conversations, people } = await import("@/db/schema");
const { and, eq, isNull } = await import("drizzle-orm");
const { importCodingTranscript } = await import("@/lib/codingTranscriptImport");
const { mapMessagesToTurnParts, canonicalJson, MAX_COPY_PARTS_CHARS } = await import("@/lib/codingTurnParts");
const { compareTurnParts } = await import("@/lib/codingTurnPartsShadow");
const { nextHlc } = await import("@/lib/hlc");
type PersonRow = typeof people.$inferSelect;

const digest = (text: string): string => createHash("sha256").update(text).digest("hex").slice(0, 16);
const wholeCopy = (): string => digest(spawnSync("sqlite3", [copyDb, ".dump"], { encoding: "utf8", maxBuffer: 1 << 30 }).stdout);
const messagesChecksum = (): string => digest(db.select().from(codingMessages).all().sort((a, b) => a.id.localeCompare(b.id)).map((r) => canonicalJson(r)).join("\n"));

const before = { whole: wholeCopy(), messages: messagesChecksum() };
let skippedTooLarge = 0, mapped = 0, created = 0, updated = 0, unchanged = 0, unplacedCount = 0, sessionsSeen = 0, skippedSessions = 0, failures = 0;

for (const s of db.select().from(codingSessions).where(isNull(codingSessions.deletedAt)).all()) {
  sessionsSeen++;
  const owner = db.select().from(people).where(eq(people.id, s.personId)).get() as PersonRow | undefined;
  if (!owner) { skippedSessions++; continue; }
  importCodingTranscript(owner, s.id);
  const conv = db.select().from(conversations).where(and(eq(conversations.codingSessionId, s.id), eq(conversations.personId, owner.id))).get();
  if (!conv) { skippedSessions++; continue; }
  const messages = db.select().from(codingMessages).where(eq(codingMessages.sessionId, s.id)).all()
    .map((r) => ({ id: r.id, sessionId: r.sessionId, personId: r.personId, seq: r.seq, role: r.role, parts: r.parts as unknown[], createdAt: r.createdAt, hlc: r.hlc }));
  const tooLarge = new Set(messages.filter((m) => JSON.stringify(m.parts).length > MAX_COPY_PARTS_CHARS).map((m) => m.id));
  skippedTooLarge += tooLarge.size;
  const turnIds = new Set(db.select({ id: conversationTurns.id }).from(conversationTurns).where(eq(conversationTurns.conversationId, conv.id)).all().map((t) => t.id));
  const { parts, unplaced } = mapMessagesToTurnParts(s.id, messages.filter((m) => !tooLarge.has(m.id)), turnIds, nextHlc);
  mapped += messages.length; unplacedCount += unplaced.length;
  for (const p of parts) {
    const existing = db.select().from(conversationTurnParts).where(eq(conversationTurnParts.messageId, p.messageId)).get();
    if (!existing) { db.insert(conversationTurnParts).values(p as typeof conversationTurnParts.$inferInsert).run(); created++; continue; }
    const same = existing.turnId === p.turnId && existing.seq === p.seq && existing.role === p.role && existing.messageCreatedAt === p.messageCreatedAt && existing.sourceHlc === p.sourceHlc && canonicalJson(existing.parts) === canonicalJson(p.parts);
    if (same) { unchanged++; continue; }
    db.update(conversationTurnParts).set({ turnId: p.turnId, seq: p.seq, role: p.role, parts: p.parts as Record<string, unknown>[], messageCreatedAt: p.messageCreatedAt, sourceHlc: p.sourceHlc, hlc: nextHlc() }).where(eq(conversationTurnParts.id, existing.id)).run();
    updated++;
  }
  const stored = db.select().from(conversationTurnParts).all().filter((r) => messages.some((m) => m.id === r.messageId)).map((r) => ({ ...r, parts: r.parts as unknown[] }));
  const report = compareTurnParts(messages, stored as never, MAX_COPY_PARTS_CHARS);
  const expectedParts = messages.length - unplaced.length;
  if (!report.ok || unplaced.length > 0) {
    failures++;
    console.log(`session ${s.id}: messages=${report.messageCount} parts=${report.partCount} unplaced=${unplaced.length} differences=${JSON.stringify(report.differences.slice(0, 10))}`);
  } else console.log(`session ${s.id}: messages=${report.messageCount} parts=${report.partCount} equal checksum=${report.sourceChecksum.slice(0, 16)} kinds=${JSON.stringify(Object.fromEntries(Object.entries(report.perKind).map(([k, v]) => [k, v.parts])))}`);
  void expectedParts;
}
sqlite.exec("PRAGMA wal_checkpoint(TRUNCATE)");
const after = { whole: wholeCopy(), messages: messagesChecksum() };
const partsTotal = db.select().from(conversationTurnParts).all().length;
console.log(JSON.stringify({ sessionsSeen, skippedSessions, messagesMapped: mapped, partsCreated: created, partsUpdated: updated, partsUnchanged: unchanged, unplaced: unplacedCount, skippedTooLarge, partsInTable: partsTotal, wholeCopyChecksum: { before: before.whole, after: after.whole }, codingMessagesChecksum: { before: before.messages, after: after.messages }, codingMessagesUnchanged: before.messages === after.messages, verdict: failures === 0 && unplacedCount === 0 ? "EQUAL" : "DIFFERENT" }, null, 2));
process.exit(failures === 0 && unplacedCount === 0 && before.messages === after.messages ? 0 : 1);
