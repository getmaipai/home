// The memory store (platform plan 4.4): "One store, the spec shape, with
// judge, recall and maintenance." This is the core memory port; `remember`
// and `forget` as ways of asking will be a default plugin package calling
// it once the package host (4.9) exists, but the store itself is core and
// usable directly today, the same way the safety layer's HTTP route
// stands in for the turn engine that doesn't exist yet (lib/safety.ts).
//
// What's built here and what's deferred is documented in
// docs/dev.md and repeated at the point it matters below; read that
// before extending this file.
import { isHeldRecord } from "@/lib/discretion/integration";
import { invalidateSentUserMessages } from "./sentUserMessages";
import { eq, and, or, ne, lt, isNull, isNotNull, inArray, notInArray, sql } from "drizzle-orm";
import { detectCredential, CREDENTIAL_SAFE_MESSAGE } from "@/lib/memoryContentPolicy";
import { db, sqlite } from "@/db";
import { memoryRecords, memoryEmbeddings, pendingEmbeddings, people, conversationTurns, conversations, entities } from "@/db/schema";
import { newMemoryRecordId } from "@/lib/memoryId";
import { toMemoryRecord } from "@/lib/memoryShape";
import { isOwnerOrAdmin, rolesById, canAccessPerson, canWritePersonMemory } from "@/lib/access";
import { speakerAgeBand } from "@/lib/ageBand";
import { tokenize } from "@/lib/text";
import { rareTermMatches } from "@/lib/memoryLexical";
import { isBareAcknowledgment } from "@/lib/guards";
import { embed, EMBED_PREPROCESS } from "@/lib/llm";
import { __hasInjectedStackClientForTests } from "@/lib/stackEngine";
import { nextHlc } from "@/lib/hlc";
import { deleteEpisodesForPerson, deleteEpisodesForTurns } from "@/lib/episodes";
import { retireOrphanSubjects } from "@/lib/subjects";
import { MemoryRecord } from "@maipai/spec/gen/ts/memory-record.js";
import { canonicalKey, ingestMemory } from "@/lib/memoryIngestion";
import { explicitSaveIds, NOT_LIVE_POINTER_SQL, originalSourceOf, promotedNoteIdOf } from "@/lib/memoryVoice";
import { getSettingValueForPerson, setValue } from "@/lib/settings";
import { trigger } from "@/lib/notifications";
import { recordForgottenFact, clearForgottenFor } from "@/lib/memoryForgotten";
import { noteQuietForget } from "@/lib/memoryQuietAutoOff";
import type { PersonRow, MemoryRecordRow } from "@/types";
import type { Result } from "@/lib/result";
import { filterRowsToRun, type MemoryRunScope } from "@/lib/memoryScope";

export type MemoryOpResult<T> = Result<T, number>;

// scope=self is "not shared with anyone" per the schema's own field
// description: no read path, however privileged, ever returns it.
// Sensitive household memories are owner/admin only.
//
// `selfOnly` (session-a-intelligence.md step 2): the turn engine's own
// recall() call sets this true so a person-scope record is only ever
// readable when it's the ACTOR's own, regardless of role - never another
// person's, even a child's, even though canAccessPerson() would
// otherwise let an owner/admin through for the explicit parental-view
// case below. A parent's own casual conversation must never surface a
// child's private facts into the model's context; the explicit
// parental view (list()/recall() called with no selfOnly, the real
// "list route's parental view", unchanged) is the only sanctioned way
// to read someone else's person-scope memories.
// AGE-01 (b): a child or a teen reads a household record by its audience.
// The "teen exception" - an adult writing a key whose audience is set to
// child so the teen never sees it - is NOT built.
type CompanionReadGate = (actor: PersonRow, companionId: string) => boolean;
let companionReadGate: CompanionReadGate = () => false;

export function registerCompanionReadGate(gate: CompanionReadGate): void {
  companionReadGate = gate;
}

// Who may change a companion's life records. Registered by lib/talent/life.ts
// (a gate, not an import of the synth registry, which would make a load cycle
// with the video and attachment code). Until it registers, only an owner or
// admin may.
let companionWriteGate: CompanionReadGate = (actor) => isOwnerOrAdmin(actor);

export function registerCompanionWriteGate(gate: CompanionReadGate): void {
  companionWriteGate = gate;
}

export function canRead(actor: PersonRow, record: MemoryRecordRow, roleOf: Map<string, string>, selfOnly = false, withholdSensitive = false, anonymous = false): boolean {
  if (isHeldRecord(record)) return false; // discretion: a held record is read only in its owner's signed-in log
  if (withholdSensitive && record.sensitive) return false;
  if (record.scope === "self") return false;
  if (record.scope === "person") {
    if (anonymous) return false;
    if (!record.person) return false;
    if (selfOnly) return record.person === actor.id;
    return canAccessPerson(actor, record.person, roleOf);
  }
  if (record.scope === "companion") {
    if (anonymous || !record.companionId || !companionReadGate(actor, record.companionId)) return false;
    if (record.sensitive) return isOwnerOrAdmin(actor);
    const band = speakerAgeBand(actor, new Date());
    if (band === "child") return record.childDisclosure === "child_ok";
    if (band === "teen") return record.childDisclosure === "child_ok" || record.childDisclosure === "teen_ok";
    return true;
  }
  // household
  // SOCIAL-ROBUST-02: an unidentified robot speaker is not the signed-in account, so it reads what a child may read and never a sensitive note,
  // whatever the account's own band or role is.
  if (anonymous) return !record.sensitive && record.childDisclosure === "child_ok";
  if (record.sensitive) return isOwnerOrAdmin(actor);
  const band = speakerAgeBand(actor, new Date());
  if (band === "child") return record.childDisclosure === "child_ok";
  if (band === "teen") return record.childDisclosure === "child_ok" || record.childDisclosure === "teen_ok";
  return true;
}

// CHAT-08 (a): whether a record is valid at a moment, by its own
// validity bounds, independent of status (status is filtered separately
// everywhere a read happens - this is about the fact's own time range,
// not about whether the record is still the current one). `valid_from`
// is inclusive, `valid_to` exclusive; null bounds are open. A bare
// date (`valid_to` with no time part, 10 chars, as `remember()` and
// `supersede()` accept) ends at the END of its day, not its start - the
// exact convention runMaintenance() already applies when it archives
// past a bare `valid_to`, so a record "valid through May 1" is read
// back through May 1, and only from May 2 onward is it out of range.
// A bound that isn't a real calendar timestamp is treated as open,
// never as hiding a fact: a malformed `valid_from` can never make a
// record invisible to a read, and a malformed `valid_to` can never
// make a record expire - the same "never hide a fact" posture
// remember() takes on a malformed `valid_from`.
export function validAt(
  record: Pick<MemoryRecordRow, "validFrom" | "validTo" | "status">,
  asOf: Date,
): boolean {
  const asOfMs = asOf.getTime();
  if (record.validFrom) {
    const fromMs = new Date(record.validFrom).getTime();
    if (!Number.isNaN(fromMs) && fromMs > asOfMs) return false;
  }
  if (record.validTo) {
    if (record.validTo.length === 10) {
      // Bare date: the record is valid through and including that day,
      // i.e. through the END of its local day. Read the three parts and
      // build local midnight at the end of that day - never
      // `new Date("YYYY-MM-DD")`, which parses as UTC.
      const [y = 0, m = 0, d = 0] = record.validTo.split("-").map(Number);
      const endMs = new Date(y, m - 1, d + 1, 0, 0, 0).getTime();
      if (asOfMs >= endMs) return false;
    } else {
      const toMs = new Date(record.validTo).getTime();
      if (!Number.isNaN(toMs) && asOfMs >= toMs) return false;
    }
  }
  return true;
}

/** MEM-AUDIT-04 (decision 7): a dated `event` stays in recall this many
 * days past its own `valid_to`, then runMaintenance() archives it as
 * "event_passed". A state has no grace: its `valid_to` wins outright. */
export const EVENT_GRACE_DAYS = 2;

/** The instant a bare-date or timestamp `valid_to` ends, by validAt()'s
 * own convention (a bare date ends at the end of its local day), or
 * null when it is unset or not a real calendar time. */
function validToEndMs(validTo: string | null): number | null {
  if (!validTo) return null;
  if (validTo.length === 10) {
    const [y = 0, m = 0, d = 0] = validTo.split("-").map(Number);
    const endMs = new Date(y, m - 1, d + 1, 0, 0, 0).getTime();
    return Number.isNaN(endMs) ? null : endMs;
  }
  const toMs = new Date(validTo).getTime();
  return Number.isNaN(toMs) ? null : toMs;
}

/** Whether an `event` record whose `valid_to` has passed is still inside
 * EVENT_GRACE_DAYS as of `asOf` (and was valid before it ended: a
 * `valid_from` in the future is still not readable). */
export function eventWithinGrace(record: Pick<MemoryRecordRow, "category" | "validFrom" | "validTo" | "status">, asOf: Date): boolean {
  if (record.category !== "event") return false;
  const endMs = validToEndMs(record.validTo);
  if (endMs === null) return false;
  const asOfMs = asOf.getTime();
  if (asOfMs < endMs) return false;
  if (asOfMs >= endMs + EVENT_GRACE_DAYS * 86_400_000) return false;
  return validAt({ ...record, validTo: null }, asOf);
}

function assertCanWrite(
  actor: PersonRow,
  scope: string,
  person: string | null | undefined,
  companionId: string | null | undefined,
  source: string,
): MemoryOpResult<true> {
  if (scope === "self") {
    if (!isOwnerOrAdmin(actor)) {
      return { ok: false, status: 403, error: "only owner or admin may write self-scope memories" };
    }
    return { ok: true, value: true };
  }
  if (scope === "person") {
    if (!person) return { ok: false, status: 400, error: "person is required when scope is person" };
    if (!canWritePersonMemory(actor, person)) {
      return { ok: false, status: 403, error: "cannot write a memory scoped to another person" };
    }
    return { ok: true, value: true };
  }
  if (scope === "household") return { ok: true, value: true };
  if (scope === "companion") {
    if (!source.startsWith("talent.")) return { ok: false, status: 403, error: "Companion scope requires a source starting with talent. Use a talent source before saving." };
    if (!companionId) return { ok: false, status: 400, error: "Companion scope requires a companion id. Set companion_id before saving." };
    if (!companionWriteGate(actor, companionId)) return { ok: false, status: 403, error: "Only the synth's maker or an admin can change its life." };
    return { ok: true, value: true };
  }
  return { ok: false, status: 400, error: `unknown scope: ${scope}` };
}

// A code review of the issue #27 fix (2026-09-06) found "privileged"
// (owner/admin-only) encoded independently in three places - routes/
// memory.ts's sanitizedRecordKind, supersede()'s enforcePrivilegedRoute
// check below, and (missing entirely) archive() - and they had already
// drifted: sanitizedRecordKind treated a non-default record_kind
// ("entity" OR "episode") as privileged, while the supersede check only
// checked for "entity". One definition, consulted everywhere a
// privileged record is written, retired or removed.
export function isPrivilegedRecordKind(kind: string): boolean {
  return kind !== "memory";
}

export function isPrivilegedRecord(row: { recordKind: string; pinned: boolean }): boolean {
  return isPrivilegedRecordKind(row.recordKind) || row.pinned;
}

export interface RememberInput {
  record_kind?: "memory" | "entity" | "episode";
  text: string;
  category: string;
  tier: string;
  scope: string;
  person?: string | null;
  companion_id?: string | null;
  /** Step 3a: the entity (entities.id) this record is about, when the
   * judge or a person could name one. */
  subject_id?: string | null;
  source: string;
  importance: number;
  fact_confidence?: number | null;
  confidence_evidence?: Array<{ source: string; at: string; kind: string }>;
  evidence?: string | null;
  skip_dedupe?: boolean;
  pinned?: boolean;
  sensitive?: boolean;
  /** NAT-07c: the judge's opening-thread withholding tag; it can only add withholding. */
  offer_withheld?: boolean | null;
  /** Discretion: told, witnessed, overheard, inferred or screen. Absent means told. */
  source_kind?: "told" | "witnessed" | "overheard" | "inferred" | "screen" | null;
  child_disclosure?: "child_ok" | "teen_ok" | "adult_only";
  child_disclosure_set_by?: string | null;
  child_disclosure_set_at?: string | null;
  embedding_space?: string | null;
  /** When the fact became/stopped being true (step 6, session-a-
   * intelligence.md: "trips and states stored as dated `state` with
   * `valid_to` when known"). Both spec fields have existed on
   * MemoryRecord since it shipped, but remember() always wrote null for
   * both until the judge needed to write a real one. */
  valid_from?: string | null;
  valid_to?: string | null;
  due_at?: string | null;
  /** Skips remember()'s own embed() round trip when the caller already
   * has a real vector for this EXACT text (lib/memoryJudge.ts's judge:
   * it already embeds a candidate fact once for its own dedupe search,
   * before deciding whether to remember() it - a code review, 2026-09-05,
   * found remember() was blindly re-embedding the identical text a
   * second time). Only safe when the vector was computed for precisely
   * the text being stored. */
  precomputed_embedding?: { space: string; vector: readonly number[]; preprocess: string };
  device_id?: string | null;
  created_by?: string | null;
}

export function remember(actor: PersonRow, input: RememberInput): MemoryOpResult<MemoryRecord> {
  const result = ingestMemory({
    actor,
    recordKind: input.record_kind,
    text: input.text,
    category: input.category,
    tier: input.tier,
    scope: input.scope as "self" | "person" | "household" | "companion",
    person: input.person,
    companion_id: input.companion_id,
    subjectId: input.subject_id,
    source: input.source,
    importance: input.importance,
    fact_confidence: input.fact_confidence,
    confidence_evidence: input.confidence_evidence,
    evidence: input.evidence,
    skipDedupe: input.skip_dedupe,
    pinned: input.pinned,
    sensitive: input.sensitive,
    offerWithheld: input.offer_withheld,
    sourceKind: input.source_kind,
    childDisclosure: input.child_disclosure,
    childDisclosureSetBy: input.child_disclosure_set_by,
    childDisclosureSetAt: input.child_disclosure_set_at,
    validFrom: input.valid_from,
    validTo: input.valid_to,
    dueAt: input.due_at,
    precomputedEmbedding: input.precomputed_embedding,
    deviceId: input.device_id,
    createdBy: input.created_by ?? actor.id,
  });
  if (!result.ok) return { ok: false, status: result.status, error: result.error };
  // MEM-07: the person asking again (not quiet extraction, whose source is a turn id) lifts the "stay forgotten" block.
  if (input.person && /^(api:|saved:|package:)/.test(input.source)) clearForgottenFor(input.person, input.text);
  return { ok: true, value: toMemoryRecord(result.record) };
}

// ==== Step 5: the vector store ====

const EMBEDDING_DIMENSION_BYTES = 4; // Float32

function vectorToBuffer(vector: readonly number[]): Buffer {
  return Buffer.from(new Float32Array(vector).buffer);
}

function bufferToVector(buffer: Buffer): Float32Array {
  // Copy into a fresh, aligned ArrayBuffer: bun:sqlite's own Buffer can
  // start at a non-4-byte-aligned offset into a shared backing store,
  // which a raw Float32Array view over it would silently misread.
  const aligned = new Uint8Array(buffer.length);
  aligned.set(buffer);
  return new Float32Array(aligned.buffer, 0, buffer.length / EMBEDDING_DIMENSION_BYTES);
}

/** Best-effort: embeds one record's text and stores the vector, or
 * queues the id for retry when the embed backend is unavailable. Never
 * throws, and never lets an UNHANDLED rejection escape this fire-and-
 * forget call either - the one contract every post-write side effect in
 * this codebase holds (logTurn()'s own "never turns a successful
 * generation into a reported failure", extended here to "never turns a
 * successful remember() into one either"). This runs unawaited
 * (`remember()`'s own `void embedMemoryRecordSafely(...)`), so by the
 * time it resolves the record it's about could already be gone (forgot,
 * a fast-following test's own reset) - storeEmbedding()/
 * queueForEmbedding() each catch that themselves rather than letting a
 * second, later exception from INSIDE this function's own catch block
 * turn into the unhandled rejection this whole function exists to
 * prevent. */
export async function embedMemoryRecordSafely(memoryId: string, text: string): Promise<void> {
  try {
    const result = await embed([text]);
    if (!result.ok) {
      queueForEmbedding(memoryId);
      return;
    }
    storeEmbedding(memoryId, result.value.model, result.value.vectors[0]!, result.value.preprocess);
  } catch (err) {
    console.error(`[memory] embed-on-write failed for ${memoryId}, queued for retry: ${(err as Error).message}`);
    queueForEmbedding(memoryId);
  }
}

function storeEmbedding(memoryId: string, space: string, vector: readonly number[], preprocess: string): void {
  try {
    const row = { memoryId, space, dims: vector.length, vector: vectorToBuffer(vector), hlc: nextHlc(), preprocess };
    db.insert(memoryEmbeddings)
      .values(row)
      .onConflictDoUpdate({ target: memoryEmbeddings.memoryId, set: row })
      .run();
    db.update(memoryRecords).set({ embeddingSpace: space, hlc: nextHlc() }).where(eq(memoryRecords.id, memoryId)).run();
    db.delete(pendingEmbeddings).where(eq(pendingEmbeddings.memoryId, memoryId)).run();
  } catch (err) {
    // The record itself is gone by now (forgot, or a test's resetDb()
    // ran before this fire-and-forget callback got to run) - nothing
    // left to attach a vector to, not a real failure.
    console.error(`[memory] could not store embedding for ${memoryId} (likely already gone): ${(err as Error).message}`);
  }
}

function queueForEmbedding(memoryId: string): void {
  try {
    db.insert(pendingEmbeddings)
      .values({ memoryId, queuedAt: new Date().toISOString() })
      .onConflictDoNothing()
      .run();
  } catch (err) {
    console.error(`[memory] could not queue ${memoryId} for embedding retry (likely already gone): ${(err as Error).message}`);
  }
}

/** The retry job (step 5: "a core job retries every minute"). One
 * batched `embed()` call for every still-live row, not one round trip
 * per row (a code review, 2026-09-05, found this awaiting `embed()`
 * one row at a time even though it already accepts an array - the same
 * "one batched query, not one per row" discipline recall()'s own vector
 * fetch already applies): a failure or an outage takes the whole batch
 * down together, so every row simply stays queued for the next tick,
 * the same "never retried forever, never blocks the rest" outcome the
 * per-row version had. A record that's been superseded/archived/
 * forgotten since being queued (or one whose text somehow no longer
 * exists) is dropped rather than retried forever, checked before the
 * batch is built so its text never has to round-trip to the embedder
 * at all. */
export async function drainPendingEmbeddings(): Promise<{ embedded: number; stillPending: number }> {
  const pending = db.select().from(pendingEmbeddings).all();
  const live: { id: string; text: string }[] = [];
  for (const row of pending) {
    const record = db.select().from(memoryRecords).where(eq(memoryRecords.id, row.memoryId)).get();
    if (!record) {
      db.delete(pendingEmbeddings).where(eq(pendingEmbeddings.memoryId, row.memoryId)).run();
      continue;
    }
    live.push({ id: record.id, text: record.text });
  }

  let embedded = 0;
  if (live.length > 0) {
    try {
      // CHAT-09: bounded to 32 records per batch so one long retry queue
      // can't hold up the whole per-minute tick; the remainder stays
      // queued and resumes on the next tick (the existing retry job's
      // resume-after-interruption contract, now explicitly bounded).
      const batch = live.slice(0, 32);
      const result = await embed(batch.map((r) => r.text));
      if (result.ok) {
        batch.forEach((r, i) => {
          storeEmbedding(r.id, result.value.model, result.value.vectors[i]!, result.value.preprocess);
          embedded++;
        });
      } // else: still down; every row stays queued for the next tick
    } catch (err) {
      console.error(`[memory] pending-embedding retry batch failed: ${(err as Error).message}`);
    }
  }
  const stillPending = db.select().from(pendingEmbeddings).all().length;
  return { embedded, stillPending };
}

/** Both halves of a run's companion rule, from the options (COMP-06). */
function scopeRowsToCompanion<T extends { source: string; companionId?: string | null; scope?: string; person?: string | null }>(rows: T[], opts: { runScope?: MemoryRunScope; viewerCompanionId?: string | null }): T[] {
  if (!opts.runScope) return filterToCompanion(rows, opts.viewerCompanionId);
  return filterRowsToRun(filterToCompanion(rows, opts.runScope.viewerCompanionId), opts.runScope);
}

/** Each companion keeps its own memories (owner's ruling, 2026-12-17). A record
 * written from a chat turn (its `source` is that turn's id) belongs to the
 * companion of the conversation the turn was in; a viewer with another
 * companion (or none) never reads it. A record with no such source (typed on
 * the Memory page, imported, the household's) is shared. `viewerCompanionId`
 * undefined means no filter (the Memory page and the parental views). */
export function filterToCompanion<T extends { source: string; companionId?: string | null; scope?: string }>(rows: T[], viewerCompanionId: string | null | undefined): T[] {
  if (viewerCompanionId === undefined || rows.length === 0) return rows;
  // PERCEPT-62: a person's fact that a bot heard is bound to that bot's companion when it is written; a companion-scope record is the companion's own life and has its own gate.
  rows = rows.filter((r) => r.scope === "companion" || !r.companionId || r.companionId === viewerCompanionId);
  const sources = [...new Set(rows.map((r) => originalSourceOf(r.source)))];
  const owner = new Map<string, string | null>();
  for (let i = 0; i < sources.length; i += 400) {
    const chunk = sources.slice(i, i + 400);
    const found = db
      .select({ turnId: conversationTurns.id, companionId: conversations.companionId })
      .from(conversationTurns)
      .innerJoin(conversations, eq(conversationTurns.conversationId, conversations.id))
      .where(inArray(conversationTurns.id, chunk))
      .all();
    for (const f of found) owner.set(f.turnId, f.companionId);
  }
  return rows.filter((r) => { const source = originalSourceOf(r.source); return !owner.has(source) || owner.get(source) === viewerCompanionId; });
}

export interface ListOptions {
  /** COMP-06: the one decision for a run (lib/memoryScope.ts). When set it replaces viewerCompanionId. */
  runScope?: MemoryRunScope;
  /** Only records of this companion's own chats, plus shared ones; undefined reads all. */
  viewerCompanionId?: string | null;
  scope?: "household" | "person" | "self" | "companion";
  scopes?: Array<"household" | "person" | "self" | "companion">;
  person?: string;
  companionId?: string;
  /** See canRead()'s own comment: turn-scoped recall only, never the
   * parental-view routes. */
  selfOnly?: boolean;
  deviceId?: string | null;
  /** Turn surface. Robot-bound records are admitted only on robot turns. */
  surface?: "chat" | "robot" | string;
  /** "all": also list robot-bound records for any robot. Only the Memory
   * page's list route sets it, so a person sees their own rapport with each
   * robot and each robot's own facts, still through canRead. Recall and
   * similarByVector never read it. */
  robotBound?: "all";
  /** CHAT-08 (a): read a record as of this moment by its own validity
   * bounds (validAt() above). Defaults to "now" (the calling moment)
   * when omitted, which is what a bare list/recall read means today: a
   * record already past its valid_to is out of range, one whose
    * valid_from hasn't started yet isn't in range yet either. */
   asOf?: Date;
  /** CHAT-08 (b): true only for an explicit historical read (`asOf`
   * present): superseded records that were valid at that moment surface
   * alongside the active ones. A current read (no `asOf`) never shows
   * a superseded record, the same rule recall() already applies - see
   * RecallOptions.includeSuperseded, honoured here in list() the way
   * recall() honours it. */
  includeSuperseded?: boolean;
  limit?: number;
  cursor?: string;
  offset?: number;
  /** Include recently ended dated events in the page, matching recall(). */
  includeEndingEvents?: boolean;
  /** Memory page's explicit faded view. Always restricted to the actor's own person records. */
  faded?: boolean;
}

/** Browsing: sorted, filtered, but never touches uses/last_used_at (that's
 * recall's job, see below: only an actual query "recalls" a memory). */
function listRows(actor: PersonRow, opts: ListOptions, asOf: Date): MemoryRecordRow[] {
  const roleOf = rolesById();
  let rows = db.select().from(memoryRecords)
    .where(opts.faded
      ? and(eq(memoryRecords.status, "archived"), eq(memoryRecords.scope, "person"), eq(memoryRecords.person, actor.id), isNull(memoryRecords.deletedAt), inArray(memoryRecords.archivedReason, ["decay", "end_date", "event_passed", "person"]))
      : opts.includeSuperseded
      ? or(eq(memoryRecords.status, "active"), eq(memoryRecords.status, "superseded"))
      : eq(memoryRecords.status, "active")).all();
  if (opts.faded) {
    return rows.sort((a, b) => (b.expiredAt ?? "").localeCompare(a.expiredAt ?? "") || b.createdAt.localeCompare(a.createdAt));
  }
  if (opts.scope) rows = rows.filter((r) => r.scope === opts.scope);
  else if (opts.scopes) rows = rows.filter((r) => opts.scopes!.includes(r.scope as "household" | "person" | "self" | "companion"));
  else rows = rows.filter((r) => r.scope === "person" || r.scope === "household");
  if (opts.person) rows = rows.filter((r) => r.person === opts.person);
  if (opts.scope === "companion" && opts.companionId) rows = rows.filter((r) => r.companionId === opts.companionId);
  rows = rows.filter((r) => opts.asOf ? validAt(r, asOf) : validAt(r, asOf) || (opts.includeEndingEvents !== false && eventWithinGrace(r, asOf)));
  rows = scopeRowsToCompanion(rows, opts);
  rows = rows.filter((r) => r.deviceId === null || (opts.robotBound === "all" && opts.deviceId == null) || (opts.deviceId != null && r.deviceId === opts.deviceId && (opts.robotBound === "all" || opts.surface === "robot")));
  rows = rows.filter((r) => canRead(actor, r, roleOf, opts.selfOnly));
  return rows.sort((a, b) => {
    if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
    if (a.importance !== b.importance) return b.importance - a.importance;
    return b.lastUsedAt.localeCompare(a.lastUsedAt);
  });
}

function pageOf(rows: MemoryRecordRow[], opts: ListOptions, asOf: Date): MemoryRecord[] {
  const start = opts.cursor ? Math.max(0, rows.findIndex((r) => r.id === opts.cursor) + 1) : opts.offset ?? 0;
  const limit = Math.min(500, Math.max(1, opts.limit ?? 100));
  return rows.slice(start, start + limit).map((row) => ({ ...toMemoryRecord(row), ...(!opts.faded && opts.includeEndingEvents !== false && !validAt(row, asOf) && eventWithinGrace(row, asOf) ? { ending: true } : {}) } as MemoryRecord));
}

export function list(actor: PersonRow, opts: ListOptions = {}): MemoryRecord[] {
  const asOf = opts.asOf ?? new Date();
  return pageOf(listRows(actor, opts, asOf), opts, asOf);
}

/** One filtered, sorted pass: the page, the true total, and the cursor for the next page. */
export function listPage(actor: PersonRow, opts: ListOptions = {}): { records: MemoryRecord[]; total: number; nextCursor: string | null } {
  const asOf = opts.asOf ?? new Date();
  const rows = listRows(actor, opts, asOf);
  const records = pageOf(rows, opts, asOf);
  const start = opts.cursor ? Math.max(0, rows.findIndex((r) => r.id === opts.cursor) + 1) : opts.offset ?? 0;
  return { records, total: rows.length, nextCursor: start + records.length < rows.length ? records.at(-1)?.id ?? null : null };
}

export interface RecallMatch {
  record: MemoryRecord;
  score: number;
  /** MEMORY-FLOOR-01: whether this match cleared its tier's own cosine
   * floor (or the keyword-fallback branch that has none) on its own
   * merit, or is here as a deterministic override: pinned (recall()'s
   * own `forceInclude`, below). MEM-AUDIT-03: an entity-name match is
   * no longer an override; it is a boost on a record that still had to
   * clear ENTITY_MIN_COSINE, so it reads false here. A caller adding
   * its OWN, stricter floor on `score` (recall()'s own composite number,
   * not a pure similarity) needs this to give the same override recall()
   * itself already gives a pinned row. Optional because the type
   * shouldn't force every future `RecallMatch` site to set it -
   * `recall()` itself is the only construction site today and always
   * does; an unset field reads as `undefined`, which every caller so
   * far treats the same as `false` in the `||`/truthy checks it's
   * actually used in. */
  forceInclude?: boolean;
  /** T3: this row sat under its tier's cosine floor and came back anyway
   * because the question shares one exact, rare term with it (see
   * lib/memoryLexical.ts). Not an override the way `forceInclude` is -
   * the score is still the ordinary composite over the row's real cosine,
   * and a caller that wants the floor back can filter these out. */
  lexical?: boolean;
}

export type RecallResult = RecallMatch[] & { withheldForBand: number };

// "Entity-first recall then scored vectors" (4.4), real as of step 5:
// entity-first (does the query mention a known entity's name? if so,
// records mentioning that entity are boosted by ENTITY_BOOST once they
// clear ENTITY_MIN_COSINE; MEM-AUDIT-03 ended the floor bypass they
// used to share with a pinned record) then real cosine
// similarity over each candidate's stored embedding (memory_embeddings,
// `embedMemoryRecordSafely()` above) when both a query vector and a
// stored one exist. Keyword overlap is now only the fallback for a
// record with no vector yet (queued, embed backend down) or a caller
// with no query vector to score against - the placeholder every score
// used to be, before this step.
// A keyword leg sits between the floors and the ranking (T3): a row a
// floor dropped is kept anyway when the question shares one exact, rare
// term with it, up to two rows per call, in lib/memoryLexical.ts.
//
// The spec's entity shape has one free-text `text` field, not a separate
// `name`/`aliases` pair (unlike the legacy hub's entities table, which
// indexed real aliases, see docs/dev.md's review queue): the convention
// in spec/fixtures/records/memory-record.entity.example.json is "Name:
// description", so the entity's "name" here is approximated as the
// tokenized words of the clause before the first colon/period/comma.
// Matching is word-set containment (every name word present as a whole
// word), not a raw substring check, so a short entity name can't
// false-positive inside an unrelated longer word.
function entityNameWords(entityText: string): Set<string> {
  const firstClause = entityText.split(/[:.,]/, 1)[0] ?? "";
  return tokenize(firstClause);
}

export interface RecallOptions extends ListOptions {
  /** Withhold all sensitive records for a surface that cannot safely say them. */
  withholdSensitive?: boolean;
  anonymous?: boolean;
  /** Household subject ids on the current turn's resolved subject stack;
   * used to count withheld records even when their text misses a keyword. */
  withheldSubjectIds?: readonly string[];
  /** Whether recall() bumps uses/last_used_at on the records it returns.
   * Defaults to true: the direct recall API and the `recall` package
   * (a result someone actually asked for and got back counts as
   * "used"). The turn engine (the retired turn engine) sets this false and bumps
   * only the subset that actually reached the model's prompt
   * (buildSystemPrompt's MAX_MEMORY_SNIPPETS truncation), via the
   * separate bumpUsage() below - not every scored candidate above
   * recall()'s own top-20 cutoff (step 2: "uses/last_used_at bump only
   * on records that reached the prompt"). */
  bumpUsage?: boolean;
  /** #88: records whose provenance is this turn are left out; the edited
   * turn's own run reads recall before the replacing row exists, so the
   * retracted statement's facts are hidden here and archived by
   * logTurn() once the edit is a real row. */
  excludeSource?: string;
  /** Robot turns may read shared records and records bound to this robot. */
  deviceId?: string | null;
   /** The query's own embedding (step 5), pre-computed by the caller:
    * recall() itself stays synchronous (pure scoring given a vector it's
    * handed is CPU work, not I/O), so any caller that can afford the
    * async embed() round trip (the retired turn engine's the turn machine, already
    * async; packageHost.ts's Host.memory.recall, made async for exactly
    * this) computes it first. Omitted (or when the embed backend is
    * down) falls back to keyword overlap for every candidate - the exact
    * placeholder behavior this step replaces, kept as the real fallback
    * it always was. */
    queryVector?: QueryVector;
  /** CHAT-08 (a): true only for an explicit historical read (a caller
   * asking "what was true at this moment"). Superseded records that
   * were valid at the asOf moment then surface; a current read (asOf
   * omitted or the turn's frozen now) never does - a superseded record
   * is no longer the current fact, regardless of what moment it was
   * valid at. Tombstones, privacy-denied records, and retention
   * archives stay excluded by canRead()/status, not by this flag. */
  includeSuperseded?: boolean;
}

// Legacy's tuned values (ported verbatim, session-a-intelligence.md step
// 5's own instruction - "record that they must be re-measured on the
// bench before v0.1"; see docs/dev.md's bench-script entry for the
// pointer): 0.7/0.2/0.1 weights, a hyperbolic recency decay (0.05/day)
// that durable records skip entirely (recency 1.0, unchanging - a
// durable fact's value doesn't fade with age the way an episodic
// aside's does). The spec's third tier, "observation", has no legacy
// counterpart; treated as episodic here, the same judgment call
// runMaintenance()'s own decay logic already made for the identical
// reason.
//
// The floors were re-measured on 2026-09-13 (#93, scripts/bench/
// recall-floor.ts, nomic-embed-text-v1.5 Q4_K_M on b10797): legacy's
// 0.37 durable and 0.55 episodic sat BELOW this embed model's null
// floor, so a general question nothing stored answers ("what year did
// the second world war end") recalled its nearest neighbors anyway. On
// a seeded household of 26 records (14 durable, 12 episodic, the
// committed bench's own seeds), thirty unrelated queries put the
// top hit at p50 0.472, p95 0.545, max 0.558 for durable and p50 0.465,
// p95 0.523, max 0.549 for episodic; ten related queries put their
// right record at 0.807 at the weakest and 0.830 at the median, top hit
// every time. 0.62 sits above the null maximum by 0.06 and below the
// weakest signal by 0.19, per tier; the same value for both since the
// tiers' null floors are within 0.01 of each other. Two bands no floor
// can split, measured on the same bench and recorded as limits: a
// question that NAMES a household member and asks what was never
// stored ("what is Pippa's favorite color") scores 0.64 to 0.86 against
// that person's other facts, inside the signal band, so those facts
// come along and the model has to abstain on the attribute (the guards
// hold it to that); and an indirect fact ("what should I cook for
// dinner" against "Marlow is vegetarian") scores 0.40 to 0.54, inside
// the null band, so it is not recalled by cosine (a pinned fact, or a
// message that names Marlow and still lands at ENTITY_MIN_COSINE or
// above, is how it surfaces).
const COSINE_WEIGHT = 0.7;
const IMPORTANCE_WEIGHT = 0.2;
const RECENCY_WEIGHT = 0.1;
const RECENCY_DECAY_PER_DAY = 0.05;
export const EPISODIC_MIN_COSINE = 0.62;
export const DURABLE_MIN_COSINE = 0.62;
/** MEM-AUDIT-03 (decision 6 of the 2026-10-31 memory audit): a record
 * matched by an entity name the message carries still needs this much
 * cosine on the vector path. Below the tier floors on purpose (the name
 * is real evidence the floor alone would discount: the "what is Pippa's
 * favorite color" band measured 0.64 to 0.86, and the indirect band 0.40
 * to 0.54, so 0.50 keeps the named-person case and still drops the
 * message that merely mentions someone), but never zero: before this,
 * the name alone bypassed the floor and any message naming a known
 * person pulled that person's whole file. The test stub's bag-of-words
 * embedding has its own calibrated tier floors below (0.37 durable,
 * 0.55 episodic); STUB_ENTITY_MIN_COSINE is its twin, measured the same
 * way: a suite query that names a subject and shares that one word with
 * a three-word fact ("what does Quill drink" against "Quill likes
 * seltzer", tests/subjects.test.ts) measures 0.26 under the stub, and
 * a query sharing no word measures near 0, so 0.25 keeps the named
 * case the way the real model's 0.64-and-up band does and still drops
 * the mention-only one. */
export const ENTITY_MIN_COSINE = 0.5;
const STUB_ENTITY_MIN_COSINE = 0.25;
/** The boost an entity match adds to the composite score once it has
 * cleared ENTITY_MIN_COSINE (vector path) or shares a content word beyond
 * the name (keyword path). Was a flat +0.5 on top of a floor bypass. */
export const ENTITY_BOOST = 0.15;
/** MEM-ELIG-01's own eligibility floor, same value as episodes.ts's
 * MIN_CONTENT_WORDS (episodeQueryEligible()) but declared separately -
 * recall()'s own eligibility check below reuses this file's own
 * queryWords/stopword list, not episodes.ts's, so the two constants
 * are not the same code path even though they share a number. */
const MEMORY_MIN_CONTENT_WORDS = 2;
/** T3: the most rows one call may admit through the keyword leg. The rule
 * exists for the question that names one specific thing (a product, a
 * model number, a nickname) the cosine floor would otherwise drop; two is
 * enough for that and small enough that a coincidental word cannot turn a
 * recall into a dump of everything mentioning it. */
const KEYWORD_LEG_MAX_ROWS = 2;
/** The measured null floor (the top hit's cosine on an unrelated
 * query, p95 and max over thirty queries) the floors above must clear;
 * a test holds the relation so a future edit cannot drop a floor under
 * the noise without re-measuring. */
export const MEASURED_NULL_FLOOR = { durable: { p95: 0.545, max: 0.558 }, episodic: { p95: 0.523, max: 0.549 }, weakestSignal: 0.807 } as const;
// Test-injected clients use the scripted stub's calibrated floors. A
// household Stack uses the model thresholds measured for the Stack model.
const STUB_EPISODIC_MIN_COSINE = 0.55;
const STUB_DURABLE_MIN_COSINE = 0.37;

function minCosineForTier(tier: string): number {
  if (__hasInjectedStackClientForTests()) return tier === "durable" ? STUB_DURABLE_MIN_COSINE : STUB_EPISODIC_MIN_COSINE;
  return tier === "durable" ? DURABLE_MIN_COSINE : EPISODIC_MIN_COSINE;
}

/** ENTITY_MIN_COSINE, or its stub-calibrated twin under a test-injected client (the same switch minCosineForTier() makes). */
function entityMinCosine(): number {
  return __hasInjectedStackClientForTests() ? STUB_ENTITY_MIN_COSINE : ENTITY_MIN_COSINE;
}

function recencyScore(tier: string, createdAt: string, nowMs: number): number {
  if (tier === "durable") return 1.0;
  const ageDays = Math.max(0, (nowMs - new Date(createdAt).getTime()) / 86_400_000);
  return 1 / (1 + ageDays * RECENCY_DECAY_PER_DAY);
}

function cosineSimilarity(a: Float32Array, b: Float32Array): number {
  if (a.length !== b.length) return 0; // a dimension mismatch (a model change mid-household) is "no match," not a crash
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i]! * b[i]!;
    normA += a[i]! * a[i]!;
    normB += b[i]! * b[i]!;
  }
  if (normA === 0 || normB === 0) return 0;
  return dot / (Math.sqrt(normA) * Math.sqrt(normB));
}

/** Best-effort query embedding for recall() callers (step 5): embeds
 * `query` and returns the vector, or `undefined` on ANY failure (no
 * embed backend, a down one, a malformed response) - recall() itself
 * already treats a missing queryVector as "fall back to keyword
 * overlap," so a caller never needs its own try/catch around this.
 * Shared by the turn machine and packageHost.ts's
 * Host.memory.recall, the two real async callers.
 *
 * Still no nomic query/passage instruction prefix here, deliberately
 * (Fix D, docs/dev.md's "Chat reliability: the 2026-09-07 incident and
 * the five fixes" - routing previously prefixed its own examples. That
 * path is retired. Prefixing this file's own writes would need every ALREADY-
 * STORED `memoryEmbeddings` row re-embedded to match - a real migration
 * over a household's actual memories, not a hash-bump-and-forget the
 * way package examples could take. the turn machine also
 * reuses the IDENTICAL utterance vector for recall (avoiding a second
 * HTTP round trip, a 2026-09-06 review fix), so a
 * query prefix here would silently mismatch routing.ts's own document
 * side too, not just this file's. Filed as its own follow-up
 * (docs/BACKLOG.md, "Chat, memory and persona"), not done here: the raw
 * text, same as what's embedded on write, until a real migration exists. */
export interface QueryVector {
  vector: Float32Array;
  space: string;
  dims: number;
  preprocess: string;
}

export async function embedQueryForRecall(query: string): Promise<QueryVector | undefined> {
  try {
    const result = await embed([query]);
    if (!result.ok) return undefined;
    const v = result.value.vectors[0]!;
    return { vector: new Float32Array(v), space: result.value.model, dims: v.length, preprocess: result.value.preprocess };
  } catch {
    return undefined;
  }
}

/** Shared by recall()'s default behavior and the retired turn engine's own
 * turn-scoped call: bumps uses/last_used_at on exactly these matches,
 * mutating each match's own `record` in place so a caller that already
 * has the returned array sees the updated count without a re-read.
 * Deliberately does NOT stamp a fresh hlc (step 10): hlc exists to
 * resolve conflicts on a record's own synced CONTENT, and a usage bump
 * happens purely from a local recall touching the record - stamping it
 * here would make an ordinary read look like a newer edit than a
 * genuinely concurrent real change to the record's text/status/tier,
 * defeating the comparison hlc exists to make correct. */
function bumpMatchUsage(matches: RecallMatch[]): void {
  const now = new Date().toISOString();
  for (const match of matches) {
    db.update(memoryRecords)
      .set({ uses: match.record.uses + 1, lastUsedAt: now })
      .where(eq(memoryRecords.id, match.record.id))
      .run();
    match.record = { ...match.record, uses: match.record.uses + 1, last_used_at: now };
  }
}

// PERF-4 (code review, 2026-09-06): scope/person used to be filtered in
// JS after loading every active row - pushed into the query itself now
// (memory_records_status_scope_person_idx, db/schema.ts, covers exactly
// this trio) so a caller asking for one person's own memories never
// pulls every OTHER household member's rows off disk just to discard
// them a moment later. Shared by recall() and similarByVector() below (a
// review found the first version of this fix copy-pasted the same three
// lines into both).
function activeStatusScopePersonWhere(opts: ListOptions) {
  const conditions = [eq(memoryRecords.status, "active")];
  if (opts.scope) conditions.push(eq(memoryRecords.scope, opts.scope));
  if (opts.person) conditions.push(eq(memoryRecords.person, opts.person));
  if (opts.scope === "companion" && opts.companionId) conditions.push(eq(memoryRecords.companionId, opts.companionId));
  return and(...conditions);
}

export function recall(actor: PersonRow, query: string, opts: RecallOptions = {}): RecallResult {
  const roleOf = rolesById();
  const asOf = opts.asOf ?? new Date();
  const conditions = [
    opts.includeSuperseded
      ? or(eq(memoryRecords.status, "active"), eq(memoryRecords.status, "superseded"))
      : eq(memoryRecords.status, "active"),
  ];
  if (opts.scope) conditions.push(eq(memoryRecords.scope, opts.scope));
  if (opts.person) conditions.push(eq(memoryRecords.person, opts.person));
  if (opts.scope === "companion" && opts.companionId) conditions.push(eq(memoryRecords.companionId, opts.companionId));
  // MEM-AUDIT-04: a dated event stays recallable for EVENT_GRACE_DAYS
  // past its own end ("how was the dentist" the day after), then
  // leaves; runMaintenance() archives it as "event_passed" on the same
  // boundary. Every other record reads as of the moment (CHAT-08).
  let rows = db.select().from(memoryRecords).where(and(...conditions)).all().filter((r) => validAt(r, asOf) || eventWithinGrace(r, asOf));
  rows = rows.filter((r) => r.deviceId === null || (opts.surface === "robot" && opts.deviceId != null && r.deviceId === opts.deviceId));
  rows = scopeRowsToCompanion(rows, opts);
  // Never a legacy profile paragraph (PROFILE_SOURCE: the weekly
  // LLM-written row the profile card in lib/memoryProfile.ts replaced,
  // MEM-AUDIT-01). The consolidation pass archives those rows; until it
  // has, one must not come back as a scored match: its own `pinned:
  // true` would set `forceInclude` below and inject the whole "this
  // week" paragraph on any eligible message, the exact leak the audit
  // traced the jacket reply to. A post-hoc review (2026-09-05) first
  // found this duplicate-injection shape, the read-side twin of the
  // dedupe-candidate bug similarByVector() below has the identical
  // fix for.
  rows = rows.filter((r) => r.source !== PROFILE_SOURCE);
  // CHAT-03, the read side: a record written before the policy existed
  // that carries a credential is hidden from recall, not deleted (the
  // household forgets it from the Memory page as before).
  rows = rows.filter((r) => !detectCredential(r.text).detected);
  if (opts.excludeSource) rows = rows.filter((r) => r.source !== opts.excludeSource);
  const queryWords = tokenize(query);
  // Until AGE-01 chunk b adds the age-band predicate to canRead(), this is
  // the sensitive household subset withheld from a child/teen turn.
  const withheldForBand = opts.withholdSensitive
    ? (() => {
        const subjectIds = new Set(opts.withheldSubjectIds ?? []);
        const subjectCount = rows.filter((r) => r.scope === "household" && r.sensitive && !canRead(actor, r, roleOf, opts.selfOnly, false) && r.subjectId !== null && subjectIds.has(r.subjectId)).length;
        return subjectCount > 0
          ? subjectCount
          : rows.filter((r) => r.scope === "household" && r.sensitive && !canRead(actor, r, roleOf, opts.selfOnly, false) && [...queryWords].some((word) => tokenize(r.text).has(word))).length;
      })()
    : 0;
  rows = rows.filter((r) => canRead(actor, r, roleOf, opts.selfOnly, opts.withholdSensitive, opts.anonymous));

  const matchedEntityNameWords: Set<string>[] = rows
    .filter((r) => r.recordKind === "entity")
    .map((r) => entityNameWords(r.text))
    .filter((nameWords) => nameWords.size > 0 && [...nameWords].every((w) => queryWords.has(w)));
  // Step 3a: the registry's own entities (lib/entities.ts) the question
  // names, by name or alias; a record whose subject_id is one of them
  // is an entity match the same way a text match is, so "what does
  // Quill drink" finds every record about Quill by id, not only the
  // ones that spell the name. An inferred entity nobody has confirmed
  // is a candidate, not knowledge (the design pass's amendment to
  // step 3a): its records are found by their words like any other,
  // never by the guessed identity.
  const matchedRegistryEntities = db
    .select({ id: entities.id, name: entities.name, aliases: entities.aliases, scope: entities.scope, person: entities.person, source: entities.source, confirmedByPersonId: entities.confirmedByPersonId })
    .from(entities)
    .where(isNull(entities.deletedAt))
    .all()
    .filter((e) => (e.scope === "household" || e.person === actor.id) && !(e.source === "inferred" && e.confirmedByPersonId === null))
    .filter((e) => [e.name, ...(JSON.parse(e.aliases) as string[])].some((n) => {
      const words = tokenize(n);
      return words.size > 0 && [...words].every((w) => queryWords.has(w));
    }));
  const subjectIds = new Set(matchedRegistryEntities.map((e) => e.id));

  // MEM-ELIG-01: whether this query has anything to recall about at all -
  // the same shape episodes.ts's episodeQueryEligible() already gives
  // episode lookups, mirrored locally rather than called, because the
  // exact rule needs to differ: episodes.ts's own contentTerms() treats
  // "there" as a stopword (built for "what were we talking about there"),
  // which would leave "hi there!" with a single content word and mark it
  // ineligible - but the pinned-identity probe of the retired memory
  // bench used exactly that query ("hi there!") and expected a pinned
  // identity fact to still surface for it, a bare greeting being a
  // conversational opener rather than a topic-free reaction; the
  // greeting test in tests/memory.test.ts (MEM-ELIG-01) keeps that rule,
  // and scripts/bench/recall-floor.ts is where the floors themselves
  // are measured. So this
  // reuses queryWords (this function's own tokenize() call above, text.ts's
  // smaller stopword list, no "there") instead of a second tokenizer. A
  // query that names a known entity is eligible on its own: every one of
  // its name words already had to survive that same tokenize() to land in
  // queryWords (entityNameWords() uses the identical tokenize()), so an
  // entity match is a content word by construction, never a bare
  // reaction. Otherwise, eligible needs real content: at least two
  // non-stopword words, and not itself a bare acknowledgment ("no
  // worries", "sure thing" - two content words by a plain count, but
  // nothing to recall about; docs/dev.md's MEMORY-RELEVANCE-01 (c) table
  // is exactly these eight). A bare GREETING is deliberately not tested
  // here (isBareAcknowledgment(), not isBareSocialTurn()), for the same
  // pinned-identity reason.
  const queryMentionsEntity = matchedEntityNameWords.length > 0 || subjectIds.size > 0;
  const queryEligibleForRecall = queryMentionsEntity || (queryWords.size >= MEMORY_MIN_CONTENT_WORDS && !isBareAcknowledgment(query));

  // One batched query for every candidate's stored vector, not one per
  // row (household scale is "hundreds of rows" per the plan's own
  // words, brute-force cosine in JS, but still one round trip).
  const vectorRows =
    rows.length > 0
      ? db
          .select()
          .from(memoryEmbeddings)
          .where(inArray(memoryEmbeddings.memoryId, rows.map((r) => r.id)))
          .all()
      : [];
  const vectorsByMemoryId = new Map(vectorRows.map((v) => [v.memoryId, bufferToVector(v.vector)]));
  const nowMs = Date.now();

  // The words every matched entity name is made of: on the keyword path
  // an entity match earns its boost only by sharing a content word
  // BEYOND these (MEM-AUDIT-03, below).
  const matchedNameWords = new Set([
    ...matchedEntityNameWords.flatMap((nameWords) => [...nameWords]),
    ...matchedRegistryEntities.flatMap((e) => [e.name, ...(JSON.parse(e.aliases) as string[])].flatMap((n) => [...tokenize(n)])),
  ]);

  // T3, the keyword leg: which readable rows share an exact, rare term
  // with the question. Computed over exactly the rows that survived the
  // canRead filter above and nothing else, so a record the actor may not
  // read is neither a candidate here nor part of the rarity count that
  // decides whether a term is rare.
  const rareTermHits = opts.queryVector && queryEligibleForRecall
    ? rareTermMatches(queryWords, rows.map((r) => ({ id: r.id, words: tokenize(r.text) })), matchedNameWords)
    : new Map<string, number>();
  const lexicalCandidates: { row: (typeof rows)[number]; cosine: number; shared: number }[] = [];

  const scored: RecallMatch[] = [];
  const vectorRowsById = new Map(vectorRows.map((v) => [v.memoryId, v]));
  for (const row of rows) {
    const words = tokenize(row.text);
    const isEntityMatch = matchedEntityNameWords.some((nameWords) => [...nameWords].every((w) => words.has(w))) || (row.subjectId !== null && subjectIds.has(row.subjectId));
    const storedVector = vectorsByMemoryId.get(row.id);

    // A pinned candidate is a deterministic override that always
    // surfaces, regardless of what cosine or keyword scoring comes back
    // with: the household said "always surface this". Real cosine
    // similarity can be negative (unlike keyword overlap, which is
    // always >= 0), so a code review (2026-09-05) found that the plain
    // `score > 0` filter below could silently drop the override anyway
    // when its cosine came back negative enough to pull the whole
    // weighted score under zero - forceInclude keeps the override real
    // all the way to the final push, not just past the floor check.
    //
    // MEM-ELIG-01: the override itself only fires for an eligible query
    // - the measured leak (docs/dev.md "MEMORY-RELEVANCE-01... (c)"): a
    // pinned record's composite score tracks its own importance and
    // recency, not the query, so without this it surfaced on "okay" and
    // "thanks" exactly as readily as on a real question.
    //
    // MEM-AUDIT-03 (docs/design/memory-audit-and-redesign-2026-10-31.md,
    // decision 6, superseding MEMORY-RELEVANCE-01's entity half): an
    // entity-name match no longer shares this bypass. On the live hub
    // any message naming a known person pulled every fact about that
    // person whatever the topic, and a small model cannot leave an
    // in-topic distractor alone. It is now a boost of ENTITY_BOOST on
    // the composite score, and the record must still be about the
    // message: cosine at or above ENTITY_MIN_COSINE on the vector path
    // (a lower bar than the tier floor, since the name is real evidence,
    // but not none), or at least one shared content word beyond the
    // name on the keyword path.
    const forceInclude = row.pinned && queryEligibleForRecall;

    let score: number;
    let lexical = false;
    const vectorRow = vectorRowsById.get(row.id);
    const identityMatch = vectorRow && opts.queryVector && vectorRow.space === opts.queryVector.space && vectorRow.dims === opts.queryVector.dims && vectorRow.preprocess === opts.queryVector.preprocess;
    let entityBoost = false;
    if (opts.queryVector && storedVector && identityMatch) {
      const cosine = cosineSimilarity(opts.queryVector.vector, storedVector);
      entityBoost = isEntityMatch && cosine >= entityMinCosine();
      // The floor excludes outright, it doesn't down-weight (legacy's
      // real behavior, confirmed against the mirror rather than
      // assumed): a candidate below its tier's floor never enters the
      // ranking at all, UNLESS it's pinned, or an entity match that
      // clears ENTITY_MIN_COSINE on its own, or (T3) the question names
      // it by one exact rare term of its own and the keyword leg still
      // has room. The row scores on its real cosine either way; the leg
      // only ever says "don't drop it", never "pretend it scored".
      if (!forceInclude && !entityBoost && cosine < minCosineForTier(row.tier)) {
        // memory-r2 D4/D5: a rare term only counts when the row is also about the message (the entity bar), and the
        // two slots go to the best candidates after the loop, not the first rows in table order.
        if (rareTermHits.has(row.id) && cosine >= entityMinCosine()) lexicalCandidates.push({ row, cosine, shared: rareTermHits.get(row.id)! });
        continue;
      }
      const recency = recencyScore(row.tier, row.createdAt, nowMs);
      score = COSINE_WEIGHT * cosine + IMPORTANCE_WEIGHT * row.importance + RECENCY_WEIGHT * recency;
    } else {
      // Keyword fallback: no query vector (embed backend down) or no
      // stored vector yet for this record (just written, still queued
      // in pending_embeddings) - the exact placeholder this step's
      // predecessor used for every record, now only for the ones that
      // genuinely have no vector to score against. Floors don't apply
      // here: they're a vector-quality gate with nothing to gate
      // without one.
      const overlap = [...queryWords].filter((w) => words.has(w)).length;
      const union = new Set([...queryWords, ...words]).size || 1;
      score = overlap / union;
      entityBoost = isEntityMatch && [...queryWords].some((w) => words.has(w) && !matchedNameWords.has(w));
    }
    if (entityBoost) score += ENTITY_BOOST;
    // A keyword-leg row surfaces on the strength of its rare term, so the
    // `score > 0` gate must not undo the admission the way it used to undo
    // a pinned row's floor bypass (the negative-cosine case above).
    if (forceInclude || lexical || score > 0) scored.push({ record: toMemoryRecord(row), score, forceInclude, ...(lexical ? { lexical: true } : {}) });
  }

  lexicalCandidates.sort((a, b) => b.shared - a.shared || b.cosine - a.cosine);
  for (const { row, cosine } of lexicalCandidates.slice(0, KEYWORD_LEG_MAX_ROWS)) {
    const score = COSINE_WEIGHT * cosine + IMPORTANCE_WEIGHT * row.importance + RECENCY_WEIGHT * recencyScore(row.tier, row.createdAt, nowMs);
    scored.push({ record: toMemoryRecord(row), score, forceInclude: false, lexical: true });
  }

  scored.sort((a, b) => b.score - a.score);
  const top = scored.slice(0, 20);

  // Recalling touches usage, per 4.4's store lifecycle; browsing (list())
  // does not. Skippable (see RecallOptions.bumpUsage's own comment) for
  // the turn engine's own call, which bumps only what actually reached
  // the prompt instead of every one of these top 20 candidates.
  if (opts.bumpUsage !== false) bumpMatchUsage(top);

  Object.defineProperty(top, "withheldForBand", { value: withheldForBand, enumerable: true });
  return top as RecallResult;
}

/** Exported for the retired turn engine's turn-scoped call: bumps usage only on the
 * records that actually reached the model's prompt (buildSystemPrompt's
 * own MAX_MEMORY_SNIPPETS truncation of recall()'s top-20 candidates),
 * per step 2's "bump only on records that reached the prompt." */
export function bumpUsage(matches: RecallMatch[]): void {
  bumpMatchUsage(matches);
}

/** Dedupe's own cosine floor (step 6, session-a-intelligence.md: "compare
 * with the actor's readable records at cosine 0.5, look at the top 5"),
 * separate from recall()'s tier floors above: dedupe asks a completely
 * different question ("is this the same fact as something already
 * stored," any tier, any category) than recall does ("is this worth
 * putting in front of the model right now"), so it gets its own
 * threshold rather than reusing EPISODIC_MIN_COSINE/DURABLE_MIN_COSINE. */
const DEDUPE_MIN_COSINE = 0.5;
const DEDUPE_TOP_N = 5;

export interface SimilarMatch {
  record: MemoryRecord;
  cosine: number;
}

/** The memory judge's own lookup (lib/memoryJudge.ts): plain top-N cosine
 * similarity over every ACTIVE record the actor can read, no keyword
 * fallback and no entity/pinned override - unlike recall(), a candidate
 * with no stored vector yet simply can't be compared and is skipped
 * (a judge run always has a real vector for the fact it just embedded;
 * a target with none yet is definitionally not a match for anything).
 * Never touches uses/last_used_at: being a dedupe candidate isn't "used"
 * the way an actual recall answer is. */
export function similarByVector(
  actor: PersonRow,
  vector: QueryVector,
  opts: ListOptions = {},
  candidateRecordKind: "memory" | "entity" = "memory",
): SimilarMatch[] {
  const roleOf = rolesById();
  const asOf = opts.asOf ?? new Date();
  let rows = db.select().from(memoryRecords).where(activeStatusScopePersonWhere(opts)).all().filter((r) => validAt(r, asOf));
  rows = rows.filter((r) => r.deviceId === null || (opts.surface === "robot" && opts.deviceId != null && r.deviceId === opts.deviceId));
  // A plain fact ("Rover: a family friend" vs. free-text prose) must
  // never dedupe against an existing entity record - a code review
  // (2026-09-05) found that without this exclusion, a fact whose
  // embedding happened to cross DEDUPE_MIN_COSINE against an existing
  // entity record could get SUPERSEDEd onto it, corrupting the
  // household's actual entity registry with plain-fact text that
  // recall()'s own entity-match boost would then silently stop
  // recognizing. Session C step 9 found the fix for THAT bug had
  // created a new one in the other direction: excluding EVERY entity
  // record unconditionally also blocked an entity-shaped fact from ever
  // deduping against an EXISTING entity of the same kind, so a household
  // mentioning "Riff is our dog" twice in two different conversations
  // got two permanent, un-mergeable entity records instead of one -
  // `candidateRecordKind` (the NEW fact's own kind, passed by the one
  // real caller, memoryJudge.ts) narrows the exclusion to exactly the
  // case the original review actually needed: an entity record is only
  // ever excluded from a PLAIN fact's own candidate pool, never from
  // another entity fact's.
  if (candidateRecordKind !== "entity") rows = rows.filter((r) => r.recordKind !== "entity");
  // Never the profile paragraph either: a post-hoc review (2026-09-05)
  // found this filter only excluded entity records, not source ===
  // PROFILE_SOURCE, so the judge's own dedupe pass could select a
  // person's profile paragraph as a merge/SUPERSEDE candidate and
  // overwrite it with an ordinary judge-authored fact under the turn's
  // own source - exactly the "written and rewritten only by consolidate,
  // never by the extractor" invariant step 7 exists to hold, broken by
  // the one lookup that wasn't taught about it.
  rows = rows.filter((r) => r.source !== PROFILE_SOURCE);
  rows = scopeRowsToCompanion(rows, opts);
  rows = rows.filter((r) => canRead(actor, r, roleOf, opts.selfOnly));

  const vectorRows =
    rows.length > 0
      ? db
          .select()
          .from(memoryEmbeddings)
          .where(inArray(memoryEmbeddings.memoryId, rows.map((r) => r.id)))
          .all()
      : [];
  const vectorsByMemoryId = new Map(vectorRows.map((v) => [v.memoryId, bufferToVector(v.vector)]));
  const vectorRowsById = new Map(vectorRows.map((v) => [v.memoryId, v]));

  const scored: SimilarMatch[] = [];
  for (const row of rows) {
    const stored = vectorsByMemoryId.get(row.id);
    if (!stored) continue;
    const vectorRow = vectorRowsById.get(row.id);
    const identityMatch =
      vectorRow &&
      vectorRow.space === vector.space &&
      vectorRow.dims === vector.dims &&
      vectorRow.preprocess === vector.preprocess;
    if (!identityMatch) continue;
    const cosine = cosineSimilarity(vector.vector, stored);
    if (cosine >= DEDUPE_MIN_COSINE) scored.push({ record: toMemoryRecord(row), cosine });
  }
  scored.sort((a, b) => b.cosine - a.cosine);
  return scored.slice(0, DEDUPE_TOP_N);
}

function getWritable(actor: PersonRow, id: string): MemoryOpResult<MemoryRecordRow> {
  const row = db.select().from(memoryRecords).where(eq(memoryRecords.id, id)).get();
  if (!row) return { ok: false, status: 404, error: "memory record not found" };
  const auth = assertCanWrite(actor, row.scope, row.person, row.companionId, row.source);
  if (!auth.ok) return auth;
  return { ok: true, value: row };
}

/** Tombstone, never a hard delete (4.4's routine lifecycle): status ->
 * archived, expired_at stamped. The one hard delete is forget(), below.
 *
 * A code review of the issue #27 fix (2026-09-06) found this route had no
 * privilege gate at all: household scope is writable by anyone
 * (assertCanWrite), so a non-owner could tombstone (delete) an owner-
 * pinned or entity-kind household record outright - achieving the same
 * "remove this from every family member's system prompt against the
 * owner's wishes" result supersede()'s own enforcePrivilegedRoute check
 * exists to prevent, just via deletion instead of rewriting. archive()
 * has exactly one caller (the HTTP route), so this is unconditional. */
export function archive(actor: PersonRow, id: string): MemoryOpResult<MemoryRecord> {
  invalidateSentUserMessages(); // REPLAY-CACHE-01: a stored replay block may carry what was just changed or forgotten
  const found = getWritable(actor, id);
  if (!found.ok) return found;
  if (found.value.status !== "active") {
    return { ok: false, status: 400, error: `cannot archive a record with status ${found.value.status}` };
  }
  if (!isOwnerOrAdmin(actor) && isPrivilegedRecord(found.value)) {
    return { ok: false, status: 403, error: "only owner or admin may archive an entity or pinned memory" };
  }
  if (found.value.scope === "person" && !canWritePersonMemory(actor, found.value.person ?? "")) return { ok: false, status: 403, error: "Only the person can change their person-scope memories." };
  const now = new Date().toISOString();
  markTurnReviewed(found.value.source);
  db.update(memoryRecords).set({ status: "archived", archivedReason: "person", expiredAt: now, hlc: nextHlc() }).where(eq(memoryRecords.id, id)).run();
  const updated = db.select().from(memoryRecords).where(eq(memoryRecords.id, id)).get()!;
  return { ok: true, value: toMemoryRecord(updated) };
}

export function restore(actor: PersonRow, id: string): MemoryOpResult<MemoryRecord> {
  invalidateSentUserMessages(); // REPLAY-CACHE-01: a stored replay block may carry what was just changed or forgotten
  const row = db.select().from(memoryRecords).where(eq(memoryRecords.id, id)).get();
  if (!row) return { ok: false, status: 404, error: "Memory not found. Check the memory id and try again." };
  if (row.deletedAt !== null || row.text === "[forgotten]") return { ok: false, status: 400, error: "This memory was forgotten and cannot be restored. Add it again if you still want it saved." };
  if (row.scope !== "person" || row.person !== actor.id) return { ok: false, status: 403, error: "Only the person this memory belongs to can restore it. Sign in as that person and try again." };
  if (row.status !== "archived" || !["decay", "end_date", "event_passed", "person"].includes(row.archivedReason ?? "")) return { ok: false, status: 400, error: "This memory was not archived by maintenance or you. Choose a faded memory and try again." };
  const now = new Date().toISOString();
  // Restoring a record that ended by date says it is still true, so the end date goes too; otherwise the next maintenance run would archive it again.
  const endedByDate = row.archivedReason === "end_date" || row.archivedReason === "event_passed";
  db.update(memoryRecords).set({ status: "active", archivedReason: null, expiredAt: null, ...(endedByDate ? { validTo: null } : {}), lastUsedAt: now, hlc: nextHlc() }).where(eq(memoryRecords.id, id)).run();
  return { ok: true, value: toMemoryRecord(db.select().from(memoryRecords).where(eq(memoryRecords.id, id)).get()!) };
}

/** AGE-01 (c): an adult chooses who may hear a household memory. The
 * setter and the time are recorded on the record itself, not just the
 * value, so a later adult can see who tightened or loosened it. */
export function setChildDisclosure(
  actor: PersonRow,
  id: string,
  value: "child_ok" | "teen_ok" | "adult_only",
): MemoryOpResult<MemoryRecord> {
  invalidateSentUserMessages(); // REPLAY-CACHE-01: a stored replay block may carry what was just changed or forgotten
  const row = db.select().from(memoryRecords).where(eq(memoryRecords.id, id)).get();
  if (!row) return { ok: false, status: 404, error: "memory record not found" };
  if (row.scope !== "household") return { ok: false, status: 400, error: "Audience changes apply to household records only. Choose a household record." };
  if (row.status === "deleted") return { ok: false, status: 400, error: "This memory was deleted and its audience cannot be changed." };
  if (speakerAgeBand(actor, new Date()) !== "adult") {
    return { ok: false, status: 403, error: "only an adult can change who may hear this" };
  }
  const now = new Date().toISOString();
  db.update(memoryRecords)
    .set({
      childDisclosure: value,
      childDisclosureSetBy: actor.id,
      childDisclosureSetAt: now,
      hlc: nextHlc(),
    })
    .where(eq(memoryRecords.id, id))
    .run();
  const updated = db.select().from(memoryRecords).where(eq(memoryRecords.id, id)).get()!;
  return { ok: true, value: toMemoryRecord(updated) };
}

/** #88: the system retiring what it wrote. When a turn is edited and
 * resent (conversation_turns.supersedes), every active record whose
 * provenance is the replaced turn is archived, the same status
 * archive() and runMaintenance() use and never a delete, so a fact
 * extracted before the edit stops surfacing while its row stays for the
 * Memory page. No actor check: the write is the judge's own, and the
 * edit that retires it belongs to the same person's conversation. */
export function archiveByProvenance(turnId: string): number {
  invalidateSentUserMessages(); // REPLAY-CACHE-01: a stored replay block may carry what was just changed or forgotten
  // A pinned record is the household's own deliberate keep, not the
  // judge's guess; an edit to the turn it came from does not retire it
  // (a review: a typo fix would otherwise silently unpin a kept fact).
  const rows = db
    .select({ id: memoryRecords.id, subjectId: memoryRecords.subjectId })
    .from(memoryRecords)
    .where(and(eq(memoryRecords.source, turnId), eq(memoryRecords.status, "active"), eq(memoryRecords.pinned, false)))
    .all();
  if (rows.length === 0) return 0;
  const now = new Date().toISOString();
  const ids = rows.map((r) => r.id);
  db.update(memoryRecords).set({ status: "archived", archivedReason: "edit", expiredAt: now, hlc: nextHlc() }).where(inArray(memoryRecords.id, ids)).run();
  // The judge's SUPERSEDE chain: when the record being retired had itself
  // replaced an older fact ("likes tea" superseded by "likes tea and
  // coffee" from the edited turn), the older fact comes back, since the
  // statement that retired it is the one being withdrawn (a review found
  // the household otherwise left with no active record for a fact the
  // edit never retracted).
  // Restored only when its own provenance is still on the branch: never
  // a record from the retracted turn itself (an interrupted judge
  // re-extracts the same turn and supersedes its own earlier fact) and
  // never one from a turn edited earlier (a review found both coming
  // back). The expiry and validity stamps supersede() put on it are
  // cleared with the status, so an active record reads as one.
  const offBranch = db.select({ id: conversationTurns.supersedes }).from(conversationTurns).where(isNotNull(conversationTurns.supersedes));
  db.update(memoryRecords)
    .set({ status: "active", supersededBy: null, expiredAt: null, validTo: null, hlc: nextHlc() })
    .where(
      and(
        inArray(memoryRecords.supersededBy, ids),
        eq(memoryRecords.status, "superseded"),
        ne(memoryRecords.source, turnId),
        notInArray(memoryRecords.source, offBranch),
      ),
    )
    .run();
  // Step 3a: the retracted statement's own entity and edges go too,
  // when nothing else keeps them (subjects.ts has the rule); after the
  // restore above, so a fact that came back still has its subject.
  retireOrphanSubjects(rows);
  return rows.length;
}

export interface SupersedeInput {
  text: string;
  /** Step 3a: the replacement's subject; the old record's when omitted. */
  subject_id?: string | null;
  category?: string;
  tier?: string;
  importance?: number;
  pinned?: boolean;
  sensitive?: boolean;
  child_disclosure?: "child_ok" | "teen_ok" | "adult_only";
  offer_withheld?: boolean | null;
  source: string;
  fact_confidence?: number | null;
  confidence_evidence?: Array<{ source: string; at: string; kind: string }>;
  allow_same_text?: boolean;
  /** The NEW record's own dated bounds (e.g. a dated state/trip fact
   * that happened to dedupe-match an existing similar record) - distinct
   * from SupersedeOptions.closeValidTo below, which is about the OLD
   * record. Omitted (the default) means the new record gets null for
   * both, same as a bare remember(). */
  valid_from?: string | null;
  valid_to?: string | null;
  device_id?: string | null;
}

export interface SupersedeOptions {
  /** Set when the OLD record is being retired because the fact it stated
   * is now false (a contradiction), not merely refined - the memory
   * judge's own distinction (step 6, session-a-intelligence.md: "a
   * contradiction supersedes and closes valid_to on the old record"),
   * distinct from expired_at (when we retired the row, stamped
   * unconditionally below) which records when it STOPPED BEING TRUE. */
  closeValidTo?: string;
  /** An edit that only rewords: the replacement keeps the old record's valid_from and valid_to. */
  keepValidity?: boolean;
  /** SEC-4 blocked a non-owner from setting `pinned: true` or a privileged
   * `record_kind` on a NEW record, but a household-scope entity/pinned
   * record is still writable by anyone per assertCanWrite's household
   * rule, and sanitizedPinned's blocked-true-becomes-undefined only stops
   * un-pinning, not the supersede itself - so a non-owner could still
   * rewrite the TEXT of an already-pinned household record while its
   * pinned status carried forward unchanged (issue #27's actual exploit:
   * a persistent line in every family member's system prompt, attacker-
   * controlled content).
   *
   * Set by the HTTP route AND by memoryJudge.ts's fact-extraction dedupe
   * path (a code review, 2026-09-06, found the judge attributes its own
   * supersede() call to the conversation's speaker - any household role,
   * including a child - and its own candidate search does not exclude
   * pinned records, so an ordinary chat turn could dedupe onto and
   * silently rewrite one with no check at all). memoryJudge.ts's OTHER
   * supersede() call (the profile-paragraph summarizer) is the one
   * genuinely different authorization path this option is NOT set for:
   * it only ever writes a person's own pinned, system-generated summary
   * of themselves, keyed to their own id, never another person's or the
   * household's record. */
  enforcePrivilegedRoute?: boolean;
  /** The Memory page's edit button: a person changing the words of a record. Stricter than the judge's own supersede (memory-r2 D10, D11). */
  editedByPerson?: boolean;
  /** MEM-04: the hlc the person's screen loaded. A different one means the record changed since, so the save is refused (409). */
  expectedHlc?: string;
}

/** memory-r2 D6: a person's forget, archive or edit of a fact made from a turn is final. Stamping the turn as already
 * reviewed keeps the idle second look from writing the fact again. Stores no text. */
function markTurnReviewed(source: string | null | undefined): void {
  if (!source) return;
  const turnId = source.replace(/^saved:/, "");
  if (turnId.startsWith("api:")) return;
  sqlite.query("UPDATE conversation_turns SET stats = json_set(coalesce(stats, '{}'), '$.memory_hindsight_at', ?) WHERE id = ? AND json_extract(coalesce(stats, '{}'), '$.memory_hindsight_at') IS NULL")
    .run(new Date().toISOString(), turnId);
}

/** Replace an active record with a new one carrying forward its scope and
 * person: the old record is retired (status superseded, expired_at
 * stamped, superseded_by pointing at the new row), never deleted. */
export function supersede(
  actor: PersonRow,
  oldId: string,
  input: SupersedeInput,
  opts: SupersedeOptions = {},
): MemoryOpResult<{ old: MemoryRecord; created: MemoryRecord }> {
  invalidateSentUserMessages(); // REPLAY-CACHE-01: a stored replay block may carry what was just changed or forgotten
  const found = getWritable(actor, oldId);
  if (!found.ok) return found;
  const old = found.value;
  if (opts.expectedHlc !== undefined && opts.expectedHlc !== old.hlc) {
    return { ok: false, status: 409, error: "This memory changed since you opened it. Close the editor, reload the Memory page and edit it again." };
  }
  if (old.status !== "active") {
    if (opts.editedByPerson) return { ok: false, status: 400, error: old.status === "archived" && old.archivedReason === "forgotten" ? "That memory was forgotten, so it cannot be edited. Add a new memory instead." : "That memory is no longer current, so it cannot be edited. Reload the Memory page and pick the current one." };
    return { ok: false, status: 400, error: `cannot supersede a record with status ${old.status}` };
  }
  if (opts.editedByPerson) {
    // D10: an adult's rows are theirs; the owner reaches only their own and a child's (the read rule).
    if (old.scope === "person" && !canAccessPerson(actor, old.person ?? "")) return { ok: false, status: 403, error: "Only the person can change their memories." };
    // D11: household rows are edited by adults who may read them, never by a child or teen.
    if (old.scope === "household") {
      const roleOf = rolesById();
      if (speakerAgeBand(actor, new Date()) !== "adult" || !canRead(actor, old, roleOf)) return { ok: false, status: 403, error: "Only an adult who can read this memory can change it." };
    }
  }
  if (opts.enforcePrivilegedRoute && !isOwnerOrAdmin(actor) && isPrivilegedRecord(old)) {
    return { ok: false, status: 403, error: "only owner or admin may supersede an entity or pinned memory" };
  }

  // memory-r2 D1: the same words (case and spacing aside) is a fix in place. remember() would hand back this very row, and
  // retiring it in favor of itself destroyed the memory.
  if (!input.allow_same_text && canonicalKey(input.text) === canonicalKey(old.text)) {
    db.update(memoryRecords).set({ text: input.text.trim(), hlc: nextHlc() }).where(eq(memoryRecords.id, oldId)).run();
    const same = toMemoryRecord(db.select().from(memoryRecords).where(eq(memoryRecords.id, oldId)).get()!);
    return { ok: true, value: { old: same, created: same } };
  }

  if (input.source?.startsWith("api:")) markTurnReviewed(originalSourceOf(old.source));
  // memory-r2 D7: a correction made in chat keeps the "saved" of the fact it replaces, so it does not start to fade.
  let newSource = input.source;
  // HOME-08: a correction of a memory promoted to a note keeps the pointer (and the original source inside it).
  if (promotedNoteIdOf(old.source)) newSource = old.source;
  else if (newSource && newSource !== old.source && !/^(api:|saved:|package:)/.test(newSource) && explicitSaveIds([{ id: old.id, source: old.source }]).has(old.id)) newSource = `saved:${newSource}`;

  const created = remember(actor, {
    record_kind: old.recordKind as RememberInput["record_kind"],
    text: input.text,
    category: input.category ?? old.category,
    // memory-r4 audit 8: a replacement never lowers a durable row (a penicillin allergy) to episodic, which decays.
    tier: input.tier === "episodic" && old.tier === "durable" ? old.tier as "durable" : input.tier ?? old.tier,
    scope: old.scope,
    person: old.person,
    child_disclosure: input.child_disclosure ?? old.childDisclosure as "child_ok" | "teen_ok" | "adult_only",
    child_disclosure_set_by: old.childDisclosureSetBy,
    child_disclosure_set_at: old.childDisclosureSetAt,
    companion_id: old.companionId,
    subject_id: input.subject_id ?? old.subjectId ?? null,
    source: newSource,
    fact_confidence: input.fact_confidence,
    confidence_evidence: input.confidence_evidence,
    skip_dedupe: input.allow_same_text,
    importance: input.importance ?? old.importance,
    pinned: input.pinned ?? old.pinned,
    sensitive: input.sensitive ?? old.sensitive,
    // NAT-07c: withholding only accumulates; a replacement of a withheld record stays withheld.
    offer_withheld: input.offer_withheld === true || old.offerWithheld === true ? true : null,
    embedding_space: old.embeddingSpace,
    valid_from: input.valid_from ?? (opts.keepValidity ? old.validFrom : null) ?? null,
    valid_to: input.valid_to ?? (opts.keepValidity ? old.validTo : null) ?? null,
    device_id: old.deviceId,
    // MEM-04: a replacement keeps the person's own words the fact was saved from.
    evidence: old.evidence ?? null,
  });
  if (!created.ok) return created;
  if (created.value.id === oldId) return { ok: true, value: { old: created.value, created: created.value } };

  const now = new Date().toISOString();
  db.update(memoryRecords)
    .set({
      status: "superseded",
      expiredAt: now,
      supersededBy: created.value.id,
      hlc: nextHlc(),
      ...(opts.closeValidTo ? { validTo: opts.closeValidTo } : {}),
    })
    .where(eq(memoryRecords.id, oldId))
    .run();
  const updatedOld = db.select().from(memoryRecords).where(eq(memoryRecords.id, oldId)).get()!;

  return { ok: true, value: { old: toMemoryRecord(updatedOld), created: created.value } };
}

function assertCanForgetOrExport(actor: PersonRow, personId: string): MemoryOpResult<true> {
  if (canAccessPerson(actor, personId, rolesById())) return { ok: true, value: true };
  return { ok: false, status: 403, error: "cannot forget or export another person's memories" };
}

// Step 10 (session-a-intelligence.md): what a tombstoned record's own
// `text` becomes. `text` keeps memory-record.schema.json's `minLength: 1`
// (relaxing it to allow "" for every record just to cover this one path
// would weaken the schema's own guarantee for every ACTIVE record, most
// of which have no business ever having empty text), so a real, fixed,
// never-a-real-fact sentinel stands in for "the actual content is gone" -
// the same shape a person's own tombstone keeps display_name but wipes
// nickname/birthdate (personLifecycle.ts's own erasePersonData()).
export const TOMBSTONE_TEXT = "[forgotten]";

/** Apply the durable erasure shape to one record. The id, tombstone time,
 * and fresh HLC remain so synced devices cannot restore the erased row. */
function tombstoneMemoryRecordInTransaction(id: string, at: string): void {
  markTurnReviewed((sqlite.query("SELECT source FROM memory_records WHERE id = ?").get(id) as { source: string | null } | null)?.source);
  sqlite.query("UPDATE memory_records SET status = 'archived', archived_reason = 'forgotten', text = ?, embedding_space = NULL, deleted_at = ?, source = '', confidence_evidence = '[]', subject_id = NULL, conflicts_with = '[]', hlc = ? WHERE id = ?")
    .run(TOMBSTONE_TEXT, at, nextHlc(), id);
  sqlite.query("DELETE FROM memory_embeddings WHERE memory_id = ?").run(id);
  sqlite.query("DELETE FROM pending_embeddings WHERE memory_id = ?").run(id);
  sqlite.query("DELETE FROM pending_memory_work WHERE memory_id = ?").run(id);
  // memory_records.device_id has ON DELETE CASCADE. Retain the binding on
  // the tombstone itself so device revocation cannot erase the sync marker.
  sqlite.query("UPDATE memory_records SET device_id = NULL WHERE id = ? AND deleted_at IS NOT NULL").run(id);
}

const tombstoneMemoryRecordTransaction = sqlite.transaction((id: string, at: string) => tombstoneMemoryRecordInTransaction(id, at));

/** Apply the durable erasure shape to one record. Safe inside or outside a
 * larger SQLite transaction; related work queues and vectors are cleared
 * with the row so no retry can rehydrate erased content. */
export function tombstoneMemoryRecord(id: string, at = new Date().toISOString()): void {
  invalidateSentUserMessages(); // REPLAY-CACHE-01: a stored replay block may carry what was just changed or forgotten
  tombstoneMemoryRecordTransaction(id, at);
}

/** Tombstone a set selected by a trusted lifecycle predicate. Caller owns
 * the surrounding transaction when this is part of a larger deletion. */
export function tombstoneMemoryRecords(ids: string[], at = new Date().toISOString()): void {
  invalidateSentUserMessages(); // REPLAY-CACHE-01: a stored replay block may carry what was just changed or forgotten
  for (const id of ids) tombstoneMemoryRecordInTransaction(id, at);
}

/** The deliberate erasure right (2.2's privacy architecture:
 * "host.data.forget(person) is mandatory for person-scoped storage").
 * Tombstones as of step 10, not a real DELETE: `status` becomes
 * `archived`, `text` and `embedding_space` are wiped, `deleted_at` is
 * set, and the row itself is kept - a hard delete cannot be told apart
 * from "never existed" once a robot or a second hub can sync, so a
 * device offline during the forget could resurrect the record right
 * back once it reconnects. Only scope=person records for this person are
 * touched; household memories that happen to mention them are out of
 * scope (a much harder redaction problem, not attempted here). */
export function forget(actor: PersonRow, personId: string): MemoryOpResult<{ deleted: number }> {
  invalidateSentUserMessages(); // REPLAY-CACHE-01: a stored replay block may carry what was just changed or forgotten
  const auth = assertCanForgetOrExport(actor, personId);
  if (!auth.ok) return auth;
  const forgotten = forgetTransaction(personId);
  return { ok: true, value: { deleted: forgotten } };
}

const forgetTransaction = sqlite.transaction((personId: string): number => {
  // Delete episodes for this person before proceeding with memory deletion.
  deleteEpisodesForPerson(personId);

  // NAT-07b: a pick-up-thread question names a memory by id and carries its text; it goes with the memories.
  sqlite.query("DELETE FROM open_questions WHERE person = ? AND kind = 'thread'").run(personId);
  const ids = sqlite.query("SELECT id FROM memory_records WHERE scope = 'person' AND person = ?").all(personId) as {
    id: string;
  }[];
  const now = new Date().toISOString();
  // One UPDATE per row, not a single bulk statement, so each tombstone
  // gets its own genuinely unique hlc (nextHlc()'s counter only advances
  // on each real call) - the identical "a flat shared stamp defeats hlc's
  // whole point" fix a code review already found necessary for migration
  // 0010's own conversations backfill. Household scale (a person's own
  // memories, not the whole store) keeps this cheap.
  for (const row of ids) {
    tombstoneMemoryRecord(row.id, now);
  }
  // Step 3a: the person's registry rows go with their memories, since
  // the erasure right is total for what is theirs: the entities the
  // judge made in their scope (local or inferred, never their own
  // person entity, which is the household's) and every person-scoped
  // relationship of theirs, the judge's (whose evidence names their
  // turns) and the ones they typed in alike. Same tombstone shape as
  // the records; the same FK order personLifecycle keeps (edges before
  // the entities they touch).
  const ownEntityIds = (
    sqlite.query("SELECT id FROM entities WHERE scope = 'person' AND person = ? AND source IN ('local', 'inferred') AND deleted_at IS NULL").all(personId) as Array<{ id: string }>
  ).map((r) => r.id);
  const edgeIds = new Set<string>();
  for (const id of ownEntityIds) {
    for (const r of sqlite.query("SELECT id FROM relationships WHERE deleted_at IS NULL AND (from_id = ? OR to_id = ?)").all(id, id) as Array<{ id: string }>) edgeIds.add(r.id);
  }
  for (const r of sqlite.query("SELECT id FROM relationships WHERE deleted_at IS NULL AND person = ?").all(personId) as Array<{ id: string }>) edgeIds.add(r.id);
  for (const id of edgeIds) sqlite.query("UPDATE relationships SET deleted_at = ?, updated_at = ?, hlc = ? WHERE id = ?").run(now, now, nextHlc(), id);
  for (const id of ownEntityIds) sqlite.query("UPDATE entities SET deleted_at = ?, updated_at = ?, hlc = ? WHERE id = ?").run(now, now, nextHlc(), id);
  return ids.length;
});

export interface BatchForgetOutcome {
  id: string;
  deleted: boolean;
  /** Why this one was left alone, in the same words a single forget
   * would have used. */
  reason?: string;
}

// A `sqlite.query(...).run(id)` per record, not the `IN (...)` bulk
// shape forgetTransaction above uses: forget() erases every record for
// ONE person under ONE auth check, so a bulk statement is safe there,
// but a batch of ids can span records with DIFFERENT owners, scopes,
// and privilege levels - each needs its OWN getWritable()/
// isPrivilegedRecord() check, so it has to be a per-row loop regardless.
function tombstone(id: string): void {
  tombstoneMemoryRecord(id);
}

/** Batch counterpart of forget(), for a list's own "forget selected"/
 * "clear all" (docs/UI.md > Batch actions, lane 3 item 4, 2026-09-13):
 * each id gets the exact same tombstone forget() applies to a whole
 * person's memories, under the same per-record rules archive() already
 * enforces (getWritable's ownership check, plus the owner/admin-only
 * gate on a pinned or entity record) - forgetting is strictly more
 * destructive than archiving (content is actually wiped), so it can
 * never be looser than it. No status check, matching forget()'s own
 * behavior: an already-archived or superseded record still gets its
 * content wiped, the same as every one of a person's records does today
 * regardless of status.
 *
 * Partial success on purpose, same reasoning as personLifecycle.ts's
 * deletePeople(): selecting ten memories and having the whole request
 * refused because one is pinned helps nobody - each is attempted under
 * its own rules and the caller is told, per id, what happened. */
export function forgetByIds(actor: PersonRow, ids: string[]): BatchForgetOutcome[] {
  invalidateSentUserMessages(); // REPLAY-CACHE-01: a stored replay block may carry what was just changed or forgotten
  const outcomes: BatchForgetOutcome[] = [];
  for (const id of ids) {
    const found = getWritable(actor, id);
    if (!found.ok) {
      outcomes.push({ id, deleted: false, reason: found.error });
      continue;
    }
    if (found.value.scope === "person" && !canWritePersonMemory(actor, found.value.person ?? "")) {
      outcomes.push({ id, deleted: false, reason: "Only the person can change their person-scope memories." });
      continue;
    }
    if (!isOwnerOrAdmin(actor) && isPrivilegedRecord(found.value)) {
      outcomes.push({ id, deleted: false, reason: "only owner or admin may forget an entity or pinned memory" });
      continue;
    }
    const learnedByJudge = found.value.person === actor.id && found.value.recordKind === "memory" && !!found.value.source &&
      !/^(api:|saved:|package:)/.test(found.value.source) && db.select({ id: conversationTurns.id }).from(conversationTurns).where(and(eq(conversationTurns.id, found.value.source), eq(conversationTurns.personId, actor.id))).get();
    const chain: string[] = [];
    const seen = new Set<string>();
    const queue = [id];
    while (queue.length) {
      const current = queue.pop()!;
      if (seen.has(current)) continue;
      seen.add(current);
      chain.push(current);
      const row = sqlite.query("SELECT superseded_by FROM memory_records WHERE id = ?").get(current) as { superseded_by: string | null } | null;
      if (row?.superseded_by) queue.push(row.superseded_by);
      const predecessors = sqlite.query("SELECT id FROM memory_records WHERE superseded_by = ?").all(current) as Array<{ id: string }>;
      for (const predecessor of predecessors) queue.push(predecessor.id);
    }
    // The verbatim episodes of the turns that made these records go with them;
    // the person's other episodes stay. Sources are read before the tombstone clears them.
    const sourceTurns = chain
      .map((recordId) => (sqlite.query("SELECT source FROM memory_records WHERE id = ?").get(recordId) as { source: string } | null)?.source ?? "")
      .filter((source) => source !== "");
    // MEM-07: keep what quiet extraction needs to not write this fact back (hashes and a vector, no text).
    if (found.value.scope === "person" && found.value.person && found.value.recordKind === "memory" && found.value.text !== TOMBSTONE_TEXT) {
      const subject = found.value.subjectId ? (sqlite.query("SELECT name FROM entities WHERE id = ?").get(found.value.subjectId) as { name: string } | null) : null;
      recordForgottenFact(found.value.person, { id, text: found.value.text, subjectName: subject?.name ?? null });
    }
    for (const recordId of chain) tombstone(recordId);
    deleteEpisodesForTurns(sourceTurns);
    sqlite.query("DELETE FROM open_questions WHERE kind = 'thread' AND subject_id = ?").run(id);
    outcomes.push({ id, deleted: true });
    if (learnedByJudge) noteQuietForget(actor, { id, savedAt: found.value.createdAt }); // MEM-05: quiet saving switches itself off when its facts keep being deleted
    // Step 3a: the entity and the edges this record brought go with it
    // when nothing else keeps them (subjects.ts has the rule).
    retireOrphanSubjects([{ subjectId: found.value.subjectId }]);
  }
  return outcomes;
}

/** Per-person export (4.14): every scope=person record about them,
 * whatever its status, so the archive is complete - EXCEPT a tombstone
 * (step 10: `deleted_at` set): its content is already wiped, so
 * returning it would only show `TOMBSTONE_TEXT` back to the person who
 * just asked to forget it, looking exactly like the erasure didn't
 * actually happen. */
export function exportPerson(actor: PersonRow, personId: string): MemoryOpResult<MemoryRecord[]> {
  const auth = assertCanForgetOrExport(actor, personId);
  if (!auth.ok) return auth;
  const rows = db
    .select()
    .from(memoryRecords)
    .where(and(eq(memoryRecords.scope, "person"), eq(memoryRecords.person, personId), isNull(memoryRecords.deletedAt)))
    .all();
  return { ok: true, value: rows.map(toMemoryRecord) };
}

// Decay and archival (4.4). Adapted from the legacy hub's
// lib/memory/maintenance.ts (principle 8: a real, tuned decay formula
// from production use, not invented from scratch this pass): a
// Generative-Agents-style exponential recency decay, blended with
// importance and a gentle usage boost, gated by a minimum age so nothing
// archives just because it's briefly unpopular. No scheduler exists yet
// (4.7) to run this on a timer, so it's a manually-triggered pass for now
// (routes/memory.ts); the thresholds are a provisional default, not read
// from a real settings key, since the settings renderer (4.6) doesn't
// exist yet either.
//
// Two deliberate departures from the legacy source, both worth knowing:
// - **Durable memories are never touched by decay or the cap**, same as
//   legacy ("never touches durable memories"); this pass additionally
//   treats the spec's `observation` tier (which legacy didn't have) the
//   same as `episodic` for decay purposes, a judgment call: an ambient
//   sensor reading is at least as disposable as a conversational aside.
// - **No purge.** Legacy's file hard-deletes archived/superseded rows
//   after PURGE_AFTER_DAYS despite its own header comment claiming
//   nothing is hard-deleted; that's a real inconsistency in the legacy
//   code, not a pattern to carry forward. Platform plan 4.4 says the
//   store "never hard-deletes" outside the deliberate `forget()` erasure
//   right, so this pass takes that literally and leaves every tombstone
//   in place indefinitely. Revisit if unbounded archive growth becomes a
//   real storage problem once this runs on real households.
const DECAY_FACTOR = 0.995; // score = DECAY_FACTOR ^ hours-since-last-used
const ARCHIVE_SCORE_THRESHOLD = 0.1;
const ARCHIVE_MIN_AGE_DAYS = 30;
const EPISODIC_CAP_PER_SCOPE = 200;
/** MEM-AUDIT-04 (decision 7 of the 2026-10-31 memory audit): a `state`
 * record with no `valid_to` of its own expires this many days after
 * `created_at`, any tier; one with a `valid_to` ends there instead (the
 * end-date pass below), earlier or later. Was 7 days from `created_at`
 * whatever `valid_to` said. */
export const STATE_EXPIRY_DAYS = 14;

function decayScore(importance: number, uses: number, lastUsedAt: string): number {
  const hoursSince = (Date.now() - new Date(lastUsedAt).getTime()) / 3_600_000;
  const recency = Math.pow(DECAY_FACTOR, hoursSince);
  const usageBoost = 1 + Math.log1p(uses) * 0.1;
  return recency * importance * usageBoost; // importance is already 0-1 in this schema
}

export function runMaintenance(): { archived: number } {
  const now = new Date();
  const nowIso = now.toISOString();
  const minAgeCutoff = new Date(now.getTime() - ARCHIVE_MIN_AGE_DAYS * 86_400_000).toISOString();
  let archived = 0;

  // T1 (saved facts never fade): a record the person explicitly asked
  // for - `remember`, "Remember this" off a reply, the Memory page - is
  // exempt from decay by provenance alone, whatever category or tier it
  // carries now (the judge may re-stamp a saved fact as `project` or
  // `goal`). Only this decay pass skips them: the `valid_to`,
  // passed-event and stale-state passes below are unchanged, so a dated
  // save still ends on its own date.
  const decayCandidates = db
    .select()
    .from(memoryRecords)
    .where(and(eq(memoryRecords.status, "active"), eq(memoryRecords.pinned, false)))
    .all()
    .filter((r) => (r.tier === "episodic" || r.tier === "observation") && !DURABLE_CATEGORIES.includes(r.category));
  const savedIds = explicitSaveIds(decayCandidates);
  const decaying = decayCandidates.filter((r) => !savedIds.has(r.id));

  const byScope = new Map<string, MemoryRecordRow[]>();
  for (const row of decaying) {
    const key = `${row.scope}:${row.person ?? ""}`;
    const bucket = byScope.get(key) ?? [];
    bucket.push(row);
    byScope.set(key, bucket);
  }

  for (const rows of byScope.values()) {
    const scored = rows
      .map((row) => ({ row, score: decayScore(row.importance, row.uses, row.lastUsedAt) }))
      .sort((a, b) => b.score - a.score);

    const toArchive = new Set<string>();
    for (const s of scored) {
      if (s.score < ARCHIVE_SCORE_THRESHOLD && s.row.lastUsedAt < minAgeCutoff) {
        toArchive.add(s.row.id);
      }
    }
    const survivors = scored.filter((s) => !toArchive.has(s.row.id));
    if (survivors.length > EPISODIC_CAP_PER_SCOPE) {
      for (const excess of survivors.slice(EPISODIC_CAP_PER_SCOPE)) toArchive.add(excess.row.id);
    }
    for (const id of toArchive) {
      db.update(memoryRecords).set({ status: "archived", archivedReason: "decay", expiredAt: nowIso, hlc: nextHlc() }).where(eq(memoryRecords.id, id)).run();
      archived++;
    }
  }

  // A record's own end date: past `valid_to` it is archived with
  // `expired_at` and nothing else changed (provenance intact). A pin
  // keeps a record from decay, not from its own end date, so pinned
  // records are archived here too. A bare date (no time part) ends at
  // the end of its day in local time, not its start: compare its local
  // date string against the local day that is strictly before today.
  // An `event` is the one category not ended here: it keeps
  // EVENT_GRACE_DAYS past its date (the pass after this one).
  const localNowMs = now.getTime() - now.getTimezoneOffset() * 60_000;
  const lastFullLocalDay = new Date(localNowMs - 86_400_000).toISOString().slice(0, 10);
  const expiredByValidTo = db
    .select({ id: memoryRecords.id, validTo: memoryRecords.validTo })
    .from(memoryRecords)
    .where(and(eq(memoryRecords.status, "active"), sql.raw(NOT_LIVE_POINTER_SQL), isNotNull(memoryRecords.validTo), ne(memoryRecords.category, "event")))
    .all()
    .filter((r) =>
      r.validTo!.length === 10
        ? r.validTo! <= lastFullLocalDay
        : r.validTo! < nowIso,
    );
  for (const row of expiredByValidTo) {
    db.update(memoryRecords).set({ status: "archived", archivedReason: "end_date", expiredAt: nowIso, hlc: nextHlc() }).where(eq(memoryRecords.id, row.id)).run();
    archived++;
  }

  // MEM-AUDIT-04: a dated event (the judge stores the event's date in
  // `valid_to`) leaves recall EVENT_GRACE_DAYS after that date: the day
  // after a dentist visit "how did it go" still finds it; a week later
  // it is history, archived as "event_passed" so an audit can tell it
  // from a decayed or ended record. recall() reads the same boundary
  // (eventWithinGrace), so the two never disagree about an event that
  // this pass has not reached yet.
  const passedEvents = db
    .select({ id: memoryRecords.id, validTo: memoryRecords.validTo })
    .from(memoryRecords)
    .where(and(eq(memoryRecords.status, "active"), sql.raw(NOT_LIVE_POINTER_SQL), eq(memoryRecords.category, "event"), isNotNull(memoryRecords.validTo)))
    .all()
    .filter((r) => {
      const endMs = validToEndMs(r.validTo);
      return endMs !== null && now.getTime() >= endMs + EVENT_GRACE_DAYS * 86_400_000;
    });
  for (const row of passedEvents) {
    db.update(memoryRecords).set({ status: "archived", archivedReason: "event_passed", expiredAt: nowIso, hlc: nextHlc() }).where(eq(memoryRecords.id, row.id)).run();
    archived++;
  }

  // "state" memories (an ongoing situation, e.g. "stressed about a
  // deadline") expire hard after STATE_EXPIRY_DAYS regardless of tier or
  // score, unless the record carries its own `valid_to`: then that date
  // wins, in either direction (the end-date pass above archives it when
  // it passes, and a state whose `valid_to` is still ahead stays past
  // the default). MEM-AUDIT-04, decision 7; the judge's promise that
  // states auto-expire lives here.
  const stateCutoff = new Date(now.getTime() - STATE_EXPIRY_DAYS * 86_400_000).toISOString();
  const staleStates = db
    .select({ id: memoryRecords.id })
    .from(memoryRecords)
    .where(
      and(
        eq(memoryRecords.status, "active"),
        eq(memoryRecords.pinned, false),
        sql.raw(NOT_LIVE_POINTER_SQL),
        eq(memoryRecords.category, "state"),
        isNull(memoryRecords.validTo),
        lt(memoryRecords.createdAt, stateCutoff),
      ),
    )
    .all();
  for (const row of staleStates) {
    db.update(memoryRecords).set({ status: "archived", archivedReason: "decay", expiredAt: nowIso, hlc: nextHlc() }).where(eq(memoryRecords.id, row.id)).run();
    archived++;
  }

  return { archived };
}

// ==== Step 6: primitives for lib/memoryJudge.ts's consolidate pass ====
//
// Both of these are unconditional system sweeps, no actor - the same
// shape runMaintenance() above already has, and for the identical
// reason: a weekly consolidation pass isn't any one person's write
// request, it's household-wide lifecycle management. The LLM-touching
// orchestration (grouping candidates, calling the model to decide a
// contradiction) lives in lib/memoryJudge.ts, not here - this file stays
// the "dumb, mechanical" half of memory lifecycle, matching the
// judge/store split runMaintenance()'s own trailer already documents.

/** Batched vector lookup with no actor/canRead filtering - the caller
 * already has the ids it wants (from its own already-authorized query)
 * and just needs their vectors, the same access similarByVector() above
 * already grants indirectly through recall-shaped calls. */
export function vectorsFor(ids: string[]): Map<string, Float32Array> {
  if (ids.length === 0) return new Map();
  const rows = db.select().from(memoryEmbeddings).where(inArray(memoryEmbeddings.memoryId, ids)).all();
  return new Map(rows.map((r) => [r.memoryId, bufferToVector(r.vector)]));
}

export { cosineSimilarity, vectorToBuffer, bufferToVector };

/** Retires an ACTIVE record in favor of one that already exists (unlike
 * supersede(), which always creates a brand-new record) - consolidate's
 * own contradiction pass: the newer of two contradicting durable facts
 * is already a fully valid record, so the older one just needs to point
 * at it, not spawn a third row saying the same thing again. `closeValidTo`
 * mirrors supersede()'s own SupersedeOptions for the identical reason:
 * a contradiction means the old fact stopped being true, not merely that
 * we stopped caring about it. */
/** Returns whether the row was actually retired: false when `oldId` is
 * no longer `active` by the time this runs (already superseded earlier
 * in the same sweep, or forgotten/archived through a concurrent request
 * this background job doesn't otherwise coordinate with) - a code
 * review (2026-09-05) found the original version wrote unconditionally
 * by id alone, unlike supersede() above (which requires `active` before
 * proceeding), so a record already retired could be silently overwritten
 * a second time. Raw sqlite, not db.update().run(): the same
 * typed-changes-count escape hatch lib/memoryId.ts's nextSeq and this
 * file's own forgetTransaction already use, needed here so the caller
 * (lib/memoryJudge.ts's runConsolidation) can tell a real retirement
 * from a no-op and stop scanning that record's pairs either way. */
export function supersedeInFavorOfExisting(oldId: string, existingId: string, closeValidTo?: string): boolean {
  invalidateSentUserMessages(); // REPLAY-CACHE-01: a stored replay block may carry what was just changed or forgotten
  const now = new Date().toISOString();
  const result = closeValidTo
    ? sqlite
        .query(
          `UPDATE memory_records SET status = 'superseded', expired_at = ?, superseded_by = ?, valid_to = ?, hlc = ? WHERE id = ? AND status = 'active' AND ${NOT_LIVE_POINTER_SQL}`,
        )
        .run(now, existingId, closeValidTo, nextHlc(), oldId)
    : sqlite
        .query(`UPDATE memory_records SET status = 'superseded', expired_at = ?, superseded_by = ?, hlc = ? WHERE id = ? AND status = 'active' AND ${NOT_LIVE_POINTER_SQL}`)
        .run(now, existingId, nextHlc(), oldId);
  return result.changes > 0;
}

// A durable record that has sat unpinned and unused since before this
// many days ago is "mis-tiered junk" (BACKLOG.md's own phrase for the
// gap this closes): durable memories are permanently exempt from
// runMaintenance()'s decay above, so a wrongly-durable fact the judge
// over-graded was otherwise immortal no matter how irrelevant it turned
// out to be. Demoting it to episodic is not a deletion - it just lets
// the existing decay path above finally see it and, if it stays unused,
// eventually archive it the normal way.
const NEVER_RECALLED_DEMOTE_DAYS = 30;

/** MEM-AUDIT-01: the categories the profile card carries on every turn
 * (lib/memoryProfile.ts). The card reads them straight from the store and
 * never bumps `uses` (a card line is background, not a recall hit), so
 * their `uses` stays 0 for as long as they stand; by design they are
 * standing facts about the person, never "mis-tiered junk", and the
 * demote pass leaves them alone. A pinned preference is already exempt
 * through the pinned check. */
const STANDING_CATEGORIES: readonly string[] = ["identity", "instruction"];
// Same durable categories as memoryJudge.categoryToTier().
const DURABLE_CATEGORIES: readonly string[] = ["identity", "relationship", "person", "preference", "instruction"];

/** Demotes every unpinned, never-recalled (uses = 0) durable record
 * older than NEVER_RECALLED_DEMOTE_DAYS to episodic, except the standing
 * categories above and except an explicit save (T1: a fact the person
 * asked the hub to remember is never mis-tiered junk, so it keeps its
 * durable tier and never reaches the decay path). Returns the count
 * demoted, the same "what did this sweep actually do" shape
 * runMaintenance() returns. */
export function demoteNeverRecalledDurables(now: Date = new Date()): number {
  const cutoff = new Date(now.getTime() - NEVER_RECALLED_DEMOTE_DAYS * 86_400_000).toISOString();
  const candidates = db
    .select({ id: memoryRecords.id, source: memoryRecords.source })
    .from(memoryRecords)
    .where(
      and(
        eq(memoryRecords.status, "active"),
        eq(memoryRecords.pinned, false),
        eq(memoryRecords.tier, "durable"),
        eq(memoryRecords.uses, 0),
        eq(memoryRecords.sensitive, false),
        lt(memoryRecords.createdAt, cutoff),
        notInArray(memoryRecords.category, [...STANDING_CATEGORIES, ...DURABLE_CATEGORIES]),
        inArray(memoryRecords.category, ["event", "project", "goal", "fact", "state"]),
      ),
    )
    .all();
  const savedIds = explicitSaveIds(candidates);
  const stale = candidates.filter((row) => !savedIds.has(row.id));
  for (const row of stale) {
    db.update(memoryRecords).set({ tier: "episodic", hlc: nextHlc() }).where(eq(memoryRecords.id, row.id)).run();
  }
  return stale.length;
}

/** Count decay-archived records whose category should have been durable.
 * This diagnostic does not change or restore any record. */
export function repairWronglyArchivedDurables(): number {
  return db
    .select({ category: memoryRecords.category })
    .from(memoryRecords)
    .where(and(eq(memoryRecords.status, "archived"), eq(memoryRecords.archivedReason, "decay")))
    .all()
    .filter((row) => DURABLE_CATEGORIES.includes(row.category)).length;
}

// ==== Step 7, retired: the profile paragraph ====
//
// "One pinned, person-scoped record per person... written and rewritten
// only by the consolidate job" (session-a-intelligence.md) was the
// weekly LLM-written paragraph. MEM-AUDIT-01 (docs/design/memory-audit-
// and-redesign-2026-10-31.md, decision 1) replaced it with the
// deterministic profile card in lib/memoryProfile.ts, read from the
// store on every turn, after the live hub's "you and your daughter
// better wear jackets" reply was traced to the paragraph's "this week"
// prose in the stable prefix. The constant stays: recall() above still
// excludes rows that carry it, lib/memoryProfile.ts refuses them as
// card members, and memoryJudge.ts's consolidation pass archives every
// one of them. Nothing reads a profile paragraph any more.
export const PROFILE_SOURCE = "memory.consolidate:profile";

// Not built this pass, deliberately (see docs/dev.md):
// - Mood and unfinished-business reads (the robot's reflect jobs):
//   robot-specific, Robot v0.1.
// - runMaintenance() scheduling (step 5's own "runMaintenance runs daily
//   via ensureCoreJob"): the function itself is unchanged by step 5 -
//   see lib/scheduler.ts for the new core job registration.
// - The sleep-time judge itself (step 6, deciding WHAT to remember from a
//   conversation) now lives in lib/memoryJudge.ts, not here - this file
//   only exports the primitives it needs (remember/supersede/
//   similarByVector), the same "core store, judge as a caller" split
//   4.4's own header names.
