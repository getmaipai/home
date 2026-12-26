// MEM-03: review only the risky facts. Quiet extraction saves a fact straight
// away, except a risky one (inferred, health, money, about another person,
// about a child), which waits here for its person to accept or discard it.
//
// A held fact is not a memory record until accepted: it is not recalled, not
// listed, not synced or exported, and nobody else can see it. Who may see a
// person's list is canAccessPerson(): the person, plus an owner or admin for a
// child, never for a teen or an adult. Discarding leaves a MEM-07 block so the
// same words are not proposed again. Held facts expire after 30 days.
import { randomUUID } from "node:crypto";
import { and, asc, desc, eq, isNull, lte } from "drizzle-orm";
import { db } from "@/db";
import { isChildBand } from "@/lib/audience";
import { memoryRecords, memoryReviewItems, people } from "@/db/schema";
import { canAccessPerson } from "@/lib/access";
import { defaultChildDisclosure } from "@/lib/childDisclosure";
import { recordForgottenText } from "@/lib/memoryForgotten";
import { remember, supersede } from "@/lib/memory";
import { isForgottenFact } from "@/lib/memoryForgotten";
import { sqlite } from "@/db";
import { ensureSubjectEntity } from "@/lib/subjects";
import type { MemoryRecord } from "@maipai/spec/gen/ts/memory-record.js";
import type { PersonRow } from "@/types";

export type ReviewReason = "child" | "health" | "money" | "about_other" | "inferred";

export const REVIEW_TTL_DAYS = 30;
const MAX_HELD_PER_PERSON = 50;

// Health: the judge's own isHealthFact() (allergy, asthma, diabetes, medication, insulin, mg, ...) plus these. A bare "doctor" is not here:
// "the doctor's office is on Elm" is an address, "diagnosed" and "surgery" are health.
const HEALTH_RE = /\b(allergen\w*|diagnos\w+|therap\w+|surgery|surgical|injur\w+|broke (?:his|her|their|my) (?:arm|leg|wrist|ankle)|cancer|depress\w+|anxiety|pregnan\w+|illness|disease|hospitali[sz]ed|chemo\w*|disorder|adhd|autis\w+|miscarriage|rehab|symptom\w*)\b/i;
// Money: a dollar amount, or a money word. No bare "5k" (a race), no "afford" ("can't afford a boat" is a wish), "owe" only with an amount or a money word.
const MONEY_RE = /(\$\s?\d|\b\d[\d,.]*\s?(?:dollars|bucks|usd)\b|\bowe[sd]?\s+(?:\w+\s+){0,2}?(?:\$?\d|money|dollars|rent|taxes|tax|debt|loan)|\b(?:salary|salaries|debts?|loans?|mortgage|income|paycheck|bankrupt\w*|credit score|net worth|rent|budget|banks?|banking|taxes|tax|savings|laid off)\b)/i;

/** MEM-09: the health or money reason for a bare line of text, or null. The same words the review hold uses, for a caller with no subject. */
export function riskyTextReason(text: string, isHealth: (text: string) => boolean): "health" | "money" | null {
  if (isHealth(text) || HEALTH_RE.test(text)) return "health";
  return MONEY_RE.test(text) ? "money" : null;
}

export interface RiskInput {
  text: string;
  /** The named subject the model gave, or null. */
  subject: { name: string; kind: string } | null;
  /** The model flagged the relation as worked out, not said. */
  relationStated: boolean | null;
  /** What the speaker actually said, to tell a stated name from a guessed one. */
  userText: string;
  /** Who the fact is about, read by factAboutness() in the judge. */
  aboutThirdParty: boolean;
  /** Names of third parties the fact mentions (lower case). */
  thirdPartyNames: string[];
  speakerId: string;
  isHealth: (text: string) => boolean;
  speakerNamed: (userText: string, name: string) => boolean;
}

function nameIsChild(name: string, speakerId: string): boolean {
  const lower = name.trim().toLowerCase();
  if (!lower) return false;
  return db.select({ id: people.id, displayName: people.displayName, nickname: people.nickname, role: people.role }).from(people).where(isNull(people.deletedAt)).all()
    .some((p) => isChildBand(p.role) && p.id !== speakerId && (p.displayName.toLowerCase() === lower || (p.nickname ?? "").toLowerCase() === lower));
}

/** The one reason a fact is held, most specific first, or null when it saves as usual. */
export function riskReasonFor(input: RiskInput): ReviewReason | null {
  const otherPerson = input.subject ? input.subject.kind === "person" && input.aboutThirdParty : input.aboutThirdParty;
  const names = [...input.thirdPartyNames, ...(input.subject ? [input.subject.name] : [])];
  if (otherPerson && names.some((n) => nameIsChild(n, input.speakerId))) return "child";
  if (input.isHealth(input.text) || HEALTH_RE.test(input.text)) return "health";
  if (MONEY_RE.test(input.text)) return "money";
  if (otherPerson) return "about_other";
  if (input.relationStated === false) return "inferred";
  if (input.subject && !input.speakerNamed(input.userText, input.subject.name)) return "inferred";
  return null;
}

export interface HoldInput {
  personId: string;
  text: string;
  evidence: string;
  reason: ReviewReason;
  category: string;
  tier: string;
  importance: number;
  sensitive: boolean;
  offerWithheld: boolean | null;
  validFrom: string | null;
  validTo: string | null;
  subject: { name: string; kind: string } | null;
  source: string;
  /** The active record this fact would replace when accepted. */
  replacesId?: string | null;
  vector?: { vector: ArrayLike<number>; space: string; dims: number; preprocess: string };
}

const sameText = (a: string, b: string) => a.normalize("NFC").replace(/\s+/g, " ").trim().toLowerCase() === b.normalize("NFC").replace(/\s+/g, " ").trim().toLowerCase();

/** Hold a risky fact for review. Returns false when the same words are already waiting. */
export function holdForReview(input: HoldInput, now: Date = new Date()): boolean {
  expireReviewItems(now);
  const waiting = db.select().from(memoryReviewItems).where(eq(memoryReviewItems.personId, input.personId)).orderBy(asc(memoryReviewItems.createdAt)).all();
  if (waiting.some((r) => sameText(r.text, input.text))) return false;
  // Already saved in these words: nothing to review.
  if (db.select({ text: memoryRecords.text }).from(memoryRecords).where(and(eq(memoryRecords.person, input.personId), eq(memoryRecords.status, "active"))).all().some((r) => sameText(r.text, input.text))) return false;
  if (waiting.length >= MAX_HELD_PER_PERSON) db.delete(memoryReviewItems).where(eq(memoryReviewItems.id, waiting[0]!.id)).run();
  const vec = input.vector ? Buffer.from(new Float32Array(Array.from(input.vector.vector)).buffer) : null;
  db.insert(memoryReviewItems).values({
    id: `rev-${randomUUID().slice(0, 12)}`,
    personId: input.personId,
    text: input.text,
    evidence: input.evidence,
    reason: input.reason,
    category: input.category,
    tier: input.tier,
    importance: input.importance,
    sensitive: input.sensitive,
    offerWithheld: input.offerWithheld,
    validFrom: input.validFrom,
    validTo: input.validTo,
    subjectName: input.subject?.name ?? null,
    subjectKind: input.subject?.kind ?? null,
    source: input.source,
    replacesId: input.replacesId ?? null,
    space: input.vector?.space ?? null,
    dims: input.vector?.dims ?? null,
    preprocess: input.vector?.preprocess ?? null,
    vector: vec,
    createdAt: now.toISOString(),
    expiresAt: new Date(now.getTime() + REVIEW_TTL_DAYS * 86_400_000).toISOString(),
  }).run();
  return true;
}

/** Held facts past their 30 days go; nothing is saved for them. */
export function expireReviewItems(now: Date = new Date()): number {
  const gone = db.delete(memoryReviewItems).where(lte(memoryReviewItems.expiresAt, now.toISOString())).returning({ id: memoryReviewItems.id }).all();
  return gone.length;
}

export interface ReviewItem {
  id: string;
  person_id: string;
  text: string;
  evidence: string;
  reason: ReviewReason;
  /** True when accepting replaces an earlier saved fact. */
  replaces: boolean;
  created_at: string;
  expires_at: string;
}

const toItem = (r: typeof memoryReviewItems.$inferSelect): ReviewItem => ({ id: r.id, person_id: r.personId, text: r.text, evidence: r.evidence, reason: r.reason as ReviewReason, replaces: r.replacesId !== null, created_at: r.createdAt, expires_at: r.expiresAt });

export type ReviewResult<T> = { ok: true; value: T } | { ok: false; status: number; error: string };
const NOT_FOUND = { ok: false as const, status: 404, error: "That item is not waiting for review. Reload the Memory page and try again." };

/** The held facts of one person (the actor's own unless a child's is asked for and the actor may see it). */
export function listReview(actor: PersonRow, personId: string = actor.id, now: Date = new Date()): ReviewResult<ReviewItem[]> {
  if (!canAccessPerson(actor, personId)) return { ok: false, status: 404, error: "No review list found for that person. Check the person and try again." };
  expireReviewItems(now);
  return { ok: true, value: db.select().from(memoryReviewItems).where(eq(memoryReviewItems.personId, personId)).orderBy(desc(memoryReviewItems.createdAt)).all().map(toItem) };
}

function loadFor(actor: PersonRow, id: string, now: Date) {
  expireReviewItems(now);
  const row = db.select().from(memoryReviewItems).where(eq(memoryReviewItems.id, id)).get();
  if (!row || !canAccessPerson(actor, row.personId)) return null;
  return row;
}

class Refused extends Error { constructor(readonly result: { ok: false; status: number; error: string }) { super(result.error); } }

/** Accept: the fact becomes a memory record with its evidence (MEM-01) and its turn as source, and leaves the list, in one transaction.
 * A fact the person forgot since it was held is refused (MEM-07). */
export function acceptReview(actor: PersonRow, id: string, now: Date = new Date()): ReviewResult<MemoryRecord> {
  const row = loadFor(actor, id, now);
  if (!row) return NOT_FOUND;
  const owner = db.select().from(people).where(and(eq(people.id, row.personId), isNull(people.deletedAt))).get();
  if (!owner) return NOT_FOUND;
  const vector = row.vector && row.space && row.preprocess && row.dims
    ? { vector: new Float32Array(new Uint8Array(row.vector).buffer), space: row.space, dims: row.dims, preprocess: row.preprocess }
    : undefined;
  if (isForgottenFact({ personId: row.personId, text: row.text, subjectName: row.subjectName, vector })) {
    return { ok: false, status: 409, error: "You forgot this earlier, so it was not saved. Discard it, or ask me to remember it again." };
  }
  try {
    return sqlite.transaction((): ReviewResult<MemoryRecord> => {
      let subjectId: string | null = null;
      if (row.subjectName && row.subjectKind) {
        const made = ensureSubjectEntity(owner, { name: row.subjectName, kind: row.subjectKind as never }, true);
        if (made.ok && made.value) subjectId = made.value.id;
      }
      const old = row.replacesId ? db.select().from(memoryRecords).where(and(eq(memoryRecords.id, row.replacesId), eq(memoryRecords.status, "active"))).get() : undefined;
      let saved: { ok: true; value: MemoryRecord } | { ok: false; status: number; error: string };
      if (old) {
        const r = supersede(actor, old.id, { text: row.text, importance: row.importance, source: row.source, valid_from: row.validFrom, valid_to: row.validTo, subject_id: subjectId, offer_withheld: row.offerWithheld, category: row.category, tier: row.tier }, { enforcePrivilegedRoute: true });
        if (r.ok) db.update(memoryRecords).set({ evidence: row.evidence }).where(eq(memoryRecords.id, r.value.created.id)).run();
        saved = r.ok ? { ok: true, value: { ...r.value.created, evidence: row.evidence } as MemoryRecord } : r;
      } else {
        saved = remember(actor, {
          text: row.text, category: row.category, tier: row.tier, scope: "person", person: row.personId, created_by: row.personId, source: row.source, evidence: row.evidence,
          importance: row.importance, sensitive: row.sensitive, child_disclosure: defaultChildDisclosure(row.text, { sensitive: row.sensitive, scope: "person" }),
          offer_withheld: row.offerWithheld, valid_from: row.validFrom, valid_to: row.validTo, subject_id: subjectId,
          precomputed_embedding: vector ? { space: vector.space, preprocess: vector.preprocess, vector: Array.from(vector.vector) } : undefined,
        });
      }
      if (!saved.ok) throw new Refused(saved);
      db.delete(memoryReviewItems).where(eq(memoryReviewItems.id, id)).run();
      return saved;
    })();
  } catch (err) {
    if (err instanceof Refused) return err.result;
    throw err;
  }
}

/** Discard: drop it and leave a text-free block, so the same words are not proposed again. */
export function discardReview(actor: PersonRow, id: string, now: Date = new Date()): ReviewResult<true> {
  const row = loadFor(actor, id, now);
  if (!row) return NOT_FOUND;
  recordForgottenText(row.personId, { text: row.text, subjectName: row.subjectName, space: row.space, dims: row.dims, preprocess: row.preprocess, vector: row.vector });
  db.delete(memoryReviewItems).where(eq(memoryReviewItems.id, id)).run();
  return { ok: true, value: true };
}
