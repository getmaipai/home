// MEM-AUDIT-01 (docs/design/memory-audit-and-redesign-2026-10-31.md,
// decision 1): the profile card. A deterministic list of the speaker's
// own standing facts, read straight from the store on every turn, in
// place of the weekly LLM-written profile paragraph (PROFILE_SOURCE
// rows in memory.ts, now archived by the consolidation pass).
//
// Why a card and not a paragraph: the live hub answered "Starting to
// get cold out" with "you and your daughter better wear jackets"
// because the paragraph named the child and the owner's "this week"
// state, and it was injected into the stable prefix on every turn
// with no relevance check. Small local models cannot ignore an
// in-topic distractor (TARG, arXiv 2511.09803; Shi et al., arXiv
// 2302.00093), so what is injected matters more than any wording
// beside it. The card holds only what is true of the person on every
// turn: who they are (`identity`), how they want the assistant to
// behave (`instruction`), the preferences they pinned themselves, and
// the facts the person explicitly saved about themselves or their
// things (amendment 2026-12-06). A relationship, person, event or
// state never enters it, saved or not: a saved fact about another
// person stays behind recall, which is what the jacket fix protects.
// Anything else reaches the prompt only through recall, gated by the
// cosine floor, when the message is about them.
import { filterToCompanion } from "@/lib/memory";
import type { MemoryRunScope } from "@/lib/memoryScope";
import { and, eq, inArray, isNull } from "drizzle-orm";
import { db } from "@/db";
import { notHeldSql } from "@/lib/discretion/integration";
import { conversationTurns, memoryRecords, people } from "@/db/schema";
import { PROFILE_SOURCE, validAt } from "@/lib/memory";
import { detectCredential } from "@/lib/memoryContentPolicy";
import { explicitSaveIds } from "@/lib/memoryVoice";
import { subjectRosterFor } from "@/lib/subjects";
import { sanitizeForPrompt } from "@/lib/promptSanitize";
import type { MemoryRecordRow } from "@/types";

/** At most this many fact lines on the card. Amended 2026-12-06: 12
 * (was 8) to hold the explicit saves as well; not yet bench-set. */
export const PROFILE_CARD_MAX_LINES = 12;
/** The fact lines together (dated, newline-joined) never exceed this
 * many characters; the lowest-importance lines are dropped to fit. The
 * rule line is fixed text and is not counted. Amended 2026-12-06: 700
 * (was 400); not yet bench-set. */
export const PROFILE_CARD_MAX_CHARS = 700;

export interface ProfileCardLine {
  /** The memory record's id (the trace names it: MEM-AUDIT-05). */
  id: string;
  text: string;
  /** The record's created_at, rendered as its date. */
  at: string;
  disclosure: "child_ok" | "teen_ok" | "adult_only";
  /** memory-r4 B2: a standing instruction about how to answer; the prompt labels it so it is followed, not read as background. */
  instruction?: boolean;
}

/** memory-r4 B2: the context item text (and date, for a fact) a card line becomes in the prompt. */
export const STANDING_PREFIX = "Obey this in every reply, it is a standing instruction from the person: ";
export function profileItemFor(line: ProfileCardLine): { text: string; at?: string; standing?: true } {
  return line.instruction ? { text: `${STANDING_PREFIX}${line.text}`, standing: true } : { text: line.text, at: line.at };
}

export interface ProfileCard {
  /** The one usage rule that precedes the fact lines. */
  ruleLine: string;
  /** Most important first, then newest; empty when the person has no
   * standing fact (the card is then not rendered at all). */
  lines: ProfileCardLine[];
}

/** The rule line: the model is told what the lines are and that they
 * are background, never a topic. Measured on frontier models only
 * (PersistBench, arXiv 2602.01146), which is why the card is also kept
 * small: the selection does the work, the line only names it. */
export function profileCardRuleLine(displayName: string): string {
  return `Background about ${sanitizeForPrompt(displayName)}. Use it only when it changes your answer, except standing instructions (reply length, tone, format), which always apply; never mention or allude to it otherwise.`;
}

/** Whether a record's category may stand on the card at all. `instruction`
 * is decision 2's new category (how the assistant should behave for this
 * person); the column is free text, so it is matched here whether or not
 * the pinned spec enum names it yet. A preference stands only when the
 * person pinned it. */
export function isProfileCardCategory(category: string, pinned: boolean): boolean {
  if (category === "identity") return true;
  if (category === "instruction") return true;
  if (category === "preference") return pinned;
  return false;
}

/** Categories an explicit save may stand on the card under (amendment
 * 2026-12-06). Never `relationship`, `person`, `event` or `state`: a
 * saved fact about another person stays behind recall, which is what
 * the jacket fix protects. */
const EXPLICIT_SAVE_CARD_CATEGORIES = new Set(["fact", "preference", "project", "goal", "place", "thing"]);

export function isSavedFactCategory(category: string): boolean {
  return EXPLICIT_SAVE_CARD_CATEGORIES.has(category);
}

/** The ordering group of a row already known to be a card member
 * (amendment 2026-12-06): pinned preferences, then instructions, then
 * identities, then explicit saves. Inside a group, most important
 * first, then newest, then id. */
function cardGroup(row: MemoryRecordRow): number {
  if (row.category === "preference" && row.pinned) return 0;
  if (row.category === "instruction") return 1;
  if (row.category === "identity") return 2;
  // Everything else that reaches here is an explicit save in its own
  // category; a saved row that also names identity or a pinned
  // preference outranks it from the groups above.
  return 3;
}

export function renderProfileCardLine(line: Pick<ProfileCardLine, "text" | "at">): string {
  return `(${line.at.slice(0, 10)}) ${line.text}`;
}

/** The card as the prompt shows it: the rule line, then one dated line
 * per fact. Exported for the tests and the bench; nodes/context.ts
 * pushes the same pieces as context items so messages.ts renders them
 * in the stable prefix. */
export function renderProfileCard(card: ProfileCard): string {
  return [card.ruleLine, ...card.lines.map(renderProfileCardLine)].join("\n");
}

function cardCandidate(row: MemoryRecordRow, now: Date, withholdSensitive: boolean, saved: boolean): boolean {
  if (row.recordKind !== "memory") return false;
  // A legacy profile paragraph (the weekly rewrite this card replaces)
  // is never a card member: the consolidation pass archives those rows,
  // and until it runs they must not come back through this door.
  if (row.source === PROFILE_SOURCE) return false;
  // Membership (amendment 2026-12-06): the standing categories as
  // before, plus a row the person explicitly saved whose category is
  // one of the self-and-things categories. An explicit save may be
  // tier `episodic`, so it does not need `durable`; everything else
  // does.
  if (!isProfileCardCategory(row.category, row.pinned) && !(saved && isSavedFactCategory(row.category))) return false;
  if (row.tier !== "durable" && !saved) return false;
  // A robot-scoped record belongs to one device's surface, not to the
  // person on every surface; the card is the person's standing
  // background wherever they speak.
  if (row.deviceId !== null) return false;
  if (withholdSensitive && row.sensitive) return false;
  if (!validAt(row, now)) return false;
  // CHAT-03, the read side: a credential stored before the policy
  // existed is withheld, not deleted.
  if (detectCredential(row.text).detected) return false;
  return true;
}

function unjudgedSaveTurns(saved: MemoryRecordRow[]): Set<string> {
  const turnIds = saved.map((r) => r.source).filter((s) => s && !/^(api:|saved:|package:)/.test(s));
  if (turnIds.length === 0) return new Set();
  return new Set(
    db.select({ id: conversationTurns.id }).from(conversationTurns)
      .where(and(inArray(conversationTurns.id, turnIds), isNull(conversationTurns.judgeStatus))).all().map((t) => t.id),
  );
}

/** First names and registry names of everyone in the household but the speaker, lower case. */
function otherNames(speaker: { id: string }): string[] {
  const rows = db.select({ id: people.id, name: people.displayName }).from(people).where(isNull(people.deletedAt)).all();
  const mine = rows.filter((p) => p.id === speaker.id).map((p) => p.name.toLowerCase());
  const names = [...rows.filter((p) => p.id !== speaker.id).map((p) => p.name), ...subjectRosterFor(speaker)];
  return names.map((n) => n.toLowerCase()).filter((n) => n.length >= 2 && !mine.includes(n));
}

function namesAnother(text: string, names: string[]): boolean {
  const words = new Set(text.toLowerCase().match(/[\p{L}']+/gu)?.map((w) => w.replace(/'s$/, "")) ?? []);
  return names.some((n) => n.split(/\s+/).every((part) => words.has(part)));
}

/** The speaker's profile card as of `now`: active, durable, person-scope
 * records of their own in the card categories, plus their explicit
 * saves at any tier; pinned preferences first, then instructions, then
 * identities, then explicit saves, most important first, then newest,
 * cut to PROFILE_CARD_MAX_LINES and PROFILE_CARD_MAX_CHARS.
 * Deterministic: the same store gives the same card, so a trace that
 * names the line ids (MEM-AUDIT-05) can be re-read later. */
export function buildProfileCard(person: { id: string; displayName: string }, now: Date = new Date(), opts: { withholdSensitive?: boolean; viewerCompanionId?: string | null; runScope?: MemoryRunScope } = {}): ProfileCard {
  const rows = filterToCompanion(db
    .select()
    .from(memoryRecords)
    .where(
      and(
        notHeldSql(),
        eq(memoryRecords.status, "active"),
        eq(memoryRecords.scope, "person"),
        eq(memoryRecords.person, person.id),
        isNull(memoryRecords.deletedAt),
      ),
    )
    .all(), opts.runScope ? opts.runScope.viewerCompanionId : opts.viewerCompanionId);
  // Explicit saves may be tier `episodic`, so the query does not pin
  // the tier; cardCandidate applies the rule per row.
  const savedIds = explicitSaveIds(rows);
  // memory-r2 D9: a save stands on the card once its turn is judged (the judge re-files a fact about someone else) and
  // never when it names another household member or registry person.
  const unjudged = unjudgedSaveTurns(rows.filter((row) => savedIds.has(row.id)));
  const others = otherNames(person);
  const members = rows.filter((row) => cardCandidate(row, now, opts.withholdSensitive === true, savedIds.has(row.id))
    && !(savedIds.has(row.id) && (unjudged.has(row.source) || namesAnother(row.text, others))));
  members.sort(
    (a, b) =>
      cardGroup(a) - cardGroup(b) ||
      b.importance - a.importance ||
      (b.createdAt < a.createdAt ? -1 : b.createdAt > a.createdAt ? 1 : 0) ||
      (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  );
  const lines: ProfileCardLine[] = members.slice(0, PROFILE_CARD_MAX_LINES).map((row) => ({ id: row.id, text: row.text, at: row.createdAt, instruction: row.category === "instruction", disclosure: row.childDisclosure as ProfileCardLine["disclosure"] }));
  // Drop from the end (the least important, then the oldest) until the
  // rendered fact lines fit the character budget.
  while (lines.length > 0 && lines.map(renderProfileCardLine).join("\n").length > PROFILE_CARD_MAX_CHARS) lines.pop();
  return { ruleLine: profileCardRuleLine(person.displayName), lines };
}
