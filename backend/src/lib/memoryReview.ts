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
import { memoryReviewItems, people } from "@/db/schema";
import { canAccessPerson } from "@/lib/access";
import { defaultChildDisclosure } from "@/lib/childDisclosure";
import { recordForgottenText } from "@/lib/memoryForgotten";
import { remember } from "@/lib/memory";
import { ensureSubjectEntity } from "@/lib/subjects";
import type { MemoryRecord } from "@maipai/spec/gen/ts/memory-record.js";
import type { PersonRow } from "@/types";

export type ReviewReason = "child" | "health" | "money" | "about_other" | "inferred";

export const REVIEW_TTL_DAYS = 30;
const MAX_HELD_PER_PERSON = 50;

const HEALTH_RE = /\b(doctor|diagnos\w+|therap\w+|surgery|surgical|cancer|depress\w+|anxiety|anxious|pregnan\w+|illness|disease|hospital\w*|chemo\w*|disorder|adhd|autis\w+|miscarriage|rehab|symptom\w*)\b/i;
const MONEY_RE = /(\$\s?\d|\b\d[\d,.]*\s?(?:dollars|bucks|usd|k)\b|\b(?:salary|salaries|debt|debts|owes?|owed|loans?|mortgage|income|paycheck|bankrupt\w*|credit score|savings|net worth|afford|laid off)\b)/i;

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
    .some((p) => p.role === "child" && p.id !== speakerId && (p.displayName.toLowerCase() === lower || (p.nickname ?? "").toLowerCase() === lower));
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
  vector?: { vector: ArrayLike<number>; space: string; dims: number; preprocess: string };
}

const sameText = (a: string, b: string) => a.normalize("NFC").replace(/\s+/g, " ").trim().toLowerCase() === b.normalize("NFC").replace(/\s+/g, " ").trim().toLowerCase();

/** Hold a risky fact for review. Returns false when the same words are already waiting. */
export function holdForReview(input: HoldInput, now: Date = new Date()): boolean {
  expireReviewItems(now);
  const waiting = db.select().from(memoryReviewItems).where(eq(memoryReviewItems.personId, input.personId)).orderBy(asc(memoryReviewItems.createdAt)).all();
  if (waiting.some((r) => sameText(r.text, input.text))) return false;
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
  created_at: string;
  expires_at: string;
}

const toItem = (r: typeof memoryReviewItems.$inferSelect): ReviewItem => ({ id: r.id, person_id: r.personId, text: r.text, evidence: r.evidence, reason: r.reason as ReviewReason, created_at: r.createdAt, expires_at: r.expiresAt });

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

/** Accept: the fact becomes a memory record with its evidence (MEM-01) and its turn as source. */
export function acceptReview(actor: PersonRow, id: string, now: Date = new Date()): ReviewResult<MemoryRecord> {
  const row = loadFor(actor, id, now);
  if (!row) return NOT_FOUND;
  const owner = db.select().from(people).where(and(eq(people.id, row.personId), isNull(people.deletedAt))).get();
  if (!owner) return NOT_FOUND;
  let subjectId: string | null = null;
  if (row.subjectName && row.subjectKind) {
    const made = ensureSubjectEntity(owner, { name: row.subjectName, kind: row.subjectKind as never }, true);
    if (made.ok && made.value) subjectId = made.value.id;
  }
  const saved = remember(actor, {
    text: row.text,
    category: row.category,
    tier: row.tier,
    scope: "person",
    person: row.personId,
    created_by: row.personId,
    source: row.source,
    evidence: row.evidence,
    importance: row.importance,
    sensitive: row.sensitive,
    child_disclosure: defaultChildDisclosure(row.text, { sensitive: row.sensitive, scope: "person" }),
    offer_withheld: row.offerWithheld,
    valid_from: row.validFrom,
    valid_to: row.validTo,
    subject_id: subjectId,
    precomputed_embedding: row.vector && row.space && row.preprocess
      ? { space: row.space, preprocess: row.preprocess, vector: Array.from(new Float32Array(new Uint8Array(row.vector).buffer)) }
      : undefined,
  });
  if (!saved.ok) return { ok: false, status: saved.status, error: saved.error };
  db.delete(memoryReviewItems).where(eq(memoryReviewItems.id, id)).run();
  return { ok: true, value: saved.value };
}

/** Discard: drop it and leave a text-free block, so the same words are not proposed again. */
export function discardReview(actor: PersonRow, id: string, now: Date = new Date()): ReviewResult<true> {
  const row = loadFor(actor, id, now);
  if (!row) return NOT_FOUND;
  recordForgottenText(row.personId, { text: row.text, subjectName: row.subjectName, space: row.space, dims: row.dims, preprocess: row.preprocess, vector: row.vector });
  db.delete(memoryReviewItems).where(eq(memoryReviewItems.id, id)).run();
  return { ok: true, value: true };
}
