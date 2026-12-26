import { db, sqlite } from "@/db";
import {
  memoryEmbeddings,
  memoryRecords,
  pendingMemoryWork,
  people,
} from "@/db/schema";
import { eq, and, isNull } from "drizzle-orm";
import { conversationTurns, conversations } from "@/db/schema";
import { nextHlc } from "@/lib/hlc";
import { originalSourceOf } from "@/lib/memoryVoice";
import { newMemoryRecordId } from "@/lib/memoryId";
import { MemoryRecord } from "@maipai/spec/gen/ts/memory-record.js";
import { detectCredential, CREDENTIAL_SAFE_MESSAGE } from "@/lib/memoryContentPolicy";
import { isOwnerOrAdmin, canWritePersonMemory } from "@/lib/access";
import { embed, type EmbedOpResult } from "@/lib/llm";
import { trackBackgroundWork } from "@/lib/backgroundWork";
import { guardWrite, labelOnWrite } from "@/lib/discretion/integration";
import type { SourceKind as DiscretionSourceKind } from "@/lib/discretion/types";

export type PersonRow = typeof people.$inferSelect;
export type IngestedRecord = typeof memoryRecords.$inferSelect;

/** Canonical display-form key for deduping: NFC, trimmed, whitespace
 * collapsed to single spaces, case-folded. */
export function canonicalKey(text: string): string {
  return text.normalize("NFC").replace(/\s+/g, " ").trim().toLowerCase();
}

function vectorToBuffer(vector: readonly number[]): Buffer {
  return Buffer.from(new Float32Array(vector).buffer);
}

/** The companion of the conversation a turn-sourced record came from: a string,
 * null (a chat with no companion), or undefined when `source` is not a chat
 * turn (typed, imported, household), which no companion filter applies to. */
export function companionOfSource(rawSource: string): string | null | undefined {
  // HOME-08: a memory promoted to a note keeps the turn it came from inside its pointer.
  const source = originalSourceOf(rawSource);
  const row = db
    .select({ companionId: conversations.companionId })
    .from(conversationTurns)
    .innerJoin(conversations, eq(conversationTurns.conversationId, conversations.id))
    .where(eq(conversationTurns.id, source))
    .get();
  return row ? row.companionId : undefined;
}

function findActiveByKey(
  scope: string,
  person: string | null,
  companionId: string | null,
  key: string,
  writerCompanion?: string | null,
): IngestedRecord | null {
  const rows = db
    .select()
    .from(memoryRecords)
    .where(
      and(
        isNull(memoryRecords.deletedAt),
        eq(memoryRecords.status, "active"),
        eq(memoryRecords.scope, scope),
        person === null
          ? isNull(memoryRecords.person)
          : eq(memoryRecords.person, person),
        companionId === null
          ? isNull(memoryRecords.companionId)
          : eq(memoryRecords.companionId, companionId),
      ),
    )
    .all();
  // Each companion keeps its own memories: a same-text record that came from
  // another companion's chat is not a duplicate for this one.
  return rows.find((r) => {
    if (canonicalKey(r.text) !== key) return false;
    if (writerCompanion === undefined) return true;
    const owner = companionOfSource(r.source);
    return owner === undefined || owner === writerCompanion;
  }) ?? null;
}

function queuePendingWork(memoryId: string, reason: string): void {
  db.insert(pendingMemoryWork)
    .values({
      memoryId,
      reason,
      queuedAt: new Date().toISOString(),
    })
    .onConflictDoNothing()
    .run();
}

function clearPendingWork(memoryId: string): void {
  db.delete(pendingMemoryWork)
    .where(eq(pendingMemoryWork.memoryId, memoryId))
    .run();
}

export function storeEmbeddingInTx(
  memoryId: string,
  space: string,
  vector: readonly number[],
  preprocess: string,
): boolean {
  return sqlite.transaction(() => {
    const existing = db
      .select({ id: memoryRecords.id, deletedAt: memoryRecords.deletedAt })
      .from(memoryRecords)
      .where(eq(memoryRecords.id, memoryId))
      .get();
    // Issue 231: an erased record (deleted_at set) never takes a late vector; a superseded or archived one can come back, so it still may.
    if (!existing || existing.deletedAt !== null) {
      clearPendingWork(memoryId);
      return false;
    }
    const row = {
      memoryId,
      space,
      dims: vector.length,
      vector: vectorToBuffer(vector),
      hlc: nextHlc(),
      preprocess,
    };
    db.insert(memoryEmbeddings)
      .values(row)
      .onConflictDoUpdate({ target: memoryEmbeddings.memoryId, set: row })
      .run();
    db.update(memoryRecords)
      .set({ embeddingSpace: space, hlc: nextHlc() })
      .where(eq(memoryRecords.id, memoryId))
      .run();
    clearPendingWork(memoryId);
    return true;
  })();
}

export type SupersedeInTxResult =
  | { ok: true; record: IngestedRecord }
  | { ok: false; status: number; error: string };

export function supersedeInTx(
  oldRecord: IngestedRecord,
  newCandidate: Omit<IngestedRecord, "id" | "hlc" | "createdAt" | "lastUsedAt" | "uses">,
): SupersedeInTxResult {
  return sqlite.transaction((): SupersedeInTxResult => {
    const newId = newMemoryRecordId(newCandidate.recordKind as "memory" | "entity" | "episode");
    const now = new Date().toISOString();
    const fullCandidate: IngestedRecord = {
      ...newCandidate,
      id: newId,
      hlc: nextHlc(),
      createdAt: now,
      lastUsedAt: now,
      uses: 0,
    };

    db.update(memoryRecords)
      .set({
        status: "superseded",
        supersededBy: newId,
        validTo: newCandidate.validTo ?? oldRecord.validTo,
        expiredAt: now,
        hlc: nextHlc(),
      })
      .where(eq(memoryRecords.id, oldRecord.id))
      .run();

    db.insert(memoryRecords)
      .values({
        id: fullCandidate.id,
        recordKind: fullCandidate.recordKind,
        text: fullCandidate.text,
        category: fullCandidate.category,
        tier: fullCandidate.tier,
        status: fullCandidate.status,
        scope: fullCandidate.scope,
        person: fullCandidate.person,
        companionId: fullCandidate.companionId,
        subjectId: fullCandidate.subjectId,
        source: fullCandidate.source,
        factConfidence: fullCandidate.factConfidence,
        confidenceEvidence: fullCandidate.confidenceEvidence,
        conflictsWith: fullCandidate.conflictsWith,
        importance: fullCandidate.importance,
        pinned: fullCandidate.pinned,
        sensitive: fullCandidate.sensitive,
        offerWithheld: fullCandidate.offerWithheld,
        childDisclosure: fullCandidate.childDisclosure,
        childDisclosureSetBy: fullCandidate.childDisclosureSetBy,
        childDisclosureSetAt: fullCandidate.childDisclosureSetAt,
        uses: fullCandidate.uses,
        createdAt: fullCandidate.createdAt,
        lastUsedAt: fullCandidate.lastUsedAt,
        validFrom: fullCandidate.validFrom,
        validTo: fullCandidate.validTo,
        dueAt: fullCandidate.dueAt,
        expiredAt: fullCandidate.expiredAt,
        supersededBy: fullCandidate.supersededBy,
        embeddingSpace: fullCandidate.embeddingSpace,
        hlc: fullCandidate.hlc,
        deletedAt: fullCandidate.deletedAt,
        archivedReason: fullCandidate.archivedReason,
        deviceId: fullCandidate.deviceId,
      })
      .run();

    return { ok: true, record: fullCandidate };
  })();
}

export type IngestInput = {
  actor: PersonRow;
  recordKind?: "memory" | "entity" | "episode";
  text: string;
  category: string;
  tier: string;
  scope: "self" | "person" | "household" | "companion";
  person?: string | null;
  companion_id?: string | null;
  subjectId?: string | null;
  source: string;
  importance: number;
  fact_confidence?: number | null;
  confidence_evidence?: Array<{ source: string; at: string; kind: string }>;
  skipDedupe?: boolean;
  /** MEM-01: the verbatim words from the person that the fact rests on. */
  evidence?: string | null;
  pinned?: boolean;
  sensitive?: boolean;
  offerWithheld?: boolean | null;
  /** Discretion: how the hub knows this (told, witnessed, overheard, inferred, screen). Absent means told. */
  sourceKind?: DiscretionSourceKind | null;
  childDisclosure?: "child_ok" | "teen_ok" | "adult_only";
  childDisclosureSetBy?: string | null;
  childDisclosureSetAt?: string | null;
  validFrom?: string | null;
  validTo?: string | null;
  dueAt?: string | null;
  precomputedEmbedding?: { space: string; vector: readonly number[]; preprocess: string };
  deviceId?: string | null;
  createdBy?: string | null;
};

export type IngestResult =
  | { ok: true; record: IngestedRecord; deduped: false }
  | { ok: true; record: IngestedRecord; deduped: true; existingId: string }
  | { ok: false; status: number; error: string };

export function ingestMemory(input: IngestInput): IngestResult {
  const text = input.text;
  const scope = input.scope;
  const person = scope === "person" ? (input.person ?? null) : null;
  const companionId = input.companion_id ?? null;
  const key = canonicalKey(text);

  if (detectCredential(text).detected) {
    return { ok: false, status: 400, error: CREDENTIAL_SAFE_MESSAGE };
  }
  const neverKept = guardWrite(text, input.sourceKind);
  if (neverKept) return { ok: false, status: 400, error: neverKept };

  if (scope === "self" && !isOwnerOrAdmin(input.actor)) {
    return { ok: false, status: 403, error: "only owner or admin may write self-scope memories" };
  }
  if (scope === "person") {
    if (!person) return { ok: false, status: 400, error: "person is required when scope is person" };
    const exists = db
      .select({ id: people.id })
      .from(people)
      .where(and(eq(people.id, person), isNull(people.deletedAt)))
      .get();
    if (!exists) return { ok: false, status: 400, error: `person not found: ${person}` };
    if (!canWritePersonMemory(input.actor, person)) return { ok: false, status: 403, error: "Only the person can change their person-scope memories." };
  }

  if (scope === "companion") {
    if (!input.source.startsWith("talent.")) {
      return { ok: false, status: 403, error: "Companion scope requires a source starting with talent. Use a talent source before saving." };
    }
    if (!companionId) {
      return { ok: false, status: 400, error: "Companion scope requires a companion id. Set companion_id before saving." };
    }
  }

  const existing = input.skipDedupe ? null : findActiveByKey(scope, person, companionId, key, scope === "person" ? companionOfSource(input.source) : undefined);
  if (existing) {
    return { ok: true, record: existing, deduped: true, existingId: existing.id };
  }

  const recordKind = input.recordKind ?? "memory";
  const now = new Date().toISOString();
  const candidate = {
    id: newMemoryRecordId(recordKind),
    record_kind: recordKind,
    text,
    category: input.category,
    tier: input.tier,
    status: "active" as const,
    scope,
    person,
    companion_id: companionId,
    subject_id: input.subjectId ?? null,
    source: input.source,
    fact_confidence: input.fact_confidence ?? null,
    confidence_evidence: (input.confidence_evidence ?? []).map((entry) => ({ source_id: entry.source, source_person_id: null, kind: entry.kind === "web" ? "corroboration" : "initial_assertion", observed_at: entry.at })),
    conflicts_with: [],
    importance: input.importance,
    pinned: input.pinned ?? false,
    sensitive: input.sensitive ?? false,
    offer_withheld: input.offerWithheld ?? null,
    child_disclosure: input.childDisclosure ?? "child_ok",
    child_disclosure_set_by: input.childDisclosureSetBy ?? null,
    child_disclosure_set_at: input.childDisclosureSetAt ?? null,
    uses: 0,
    created_at: now,
    last_used_at: now,
    valid_from: input.validFrom ?? null,
    valid_to: input.validTo ?? null,
    due_at: input.dueAt ?? null,
    expired_at: null,
    superseded_by: null,
    embedding_space: null,
    hlc: nextHlc(),
    deleted_at: null,
    device_id: input.deviceId ?? null,
    created_by: input.createdBy ?? null,
  };

  const parsed = MemoryRecord.safeParse(candidate);
  if (!parsed.success) {
    return { ok: false, status: 400, error: parsed.error.issues.map((i: { message: string }) => i.message).join("; ") };
  }

  const memoryId = parsed.data.id;

  const record: IngestedRecord = {
    id: parsed.data.id,
    recordKind: parsed.data.record_kind,
    text: parsed.data.text,
    category: parsed.data.category,
    tier: parsed.data.tier,
    status: parsed.data.status,
    scope: parsed.data.scope,
    person: parsed.data.person ?? null,
    companionId,
    subjectId: parsed.data.subject_id ?? null,
    source: parsed.data.source,
    factConfidence: parsed.data.fact_confidence,
    confidenceEvidence: JSON.stringify(input.confidence_evidence ?? []),
    evidence: input.evidence ?? null,
    conflictsWith: JSON.stringify(parsed.data.conflicts_with ?? []),
    importance: parsed.data.importance,
    pinned: parsed.data.pinned,
    sensitive: parsed.data.sensitive,
    offerWithheld: parsed.data.offer_withheld ?? null,
    factType: null, beliefStatus: null, origin: null, cardinality: null, derivedFrom: null, blockedUntil: null,
    childDisclosure: parsed.data.child_disclosure ?? "child_ok",
    childDisclosureSetBy: parsed.data.child_disclosure_set_by,
    childDisclosureSetAt: parsed.data.child_disclosure_set_at,
    uses: parsed.data.uses,
    createdAt: parsed.data.created_at,
    lastUsedAt: parsed.data.last_used_at,
    validFrom: parsed.data.valid_from,
    validTo: parsed.data.valid_to,
    dueAt: parsed.data.due_at,
    expiredAt: parsed.data.expired_at,
    supersededBy: parsed.data.superseded_by,
    embeddingSpace: parsed.data.embedding_space,
    hlc: parsed.data.hlc,
    deletedAt: parsed.data.deleted_at,
    archivedReason: parsed.data.archived_reason ?? null,
    deviceId: parsed.data.device_id ?? null,
    createdBy: parsed.data.created_by ?? null,    discretion: null, discretionTopics: null, sourceKind: null, discretionOwner: null, audience: null, subjects: null,
    releaseAt: null, fadesAt: null, labelSource: null, lastSeenAt: null,
  };

  db.insert(memoryRecords)
    .values(record)
    .run();
  labelOnWrite(memoryId, { text, sourceKind: input.sourceKind, person });

  if (input.precomputedEmbedding) {
    storeEmbeddingInTx(memoryId, input.precomputedEmbedding.space, input.precomputedEmbedding.vector, input.precomputedEmbedding.preprocess);
  } else {
    trackBackgroundWork(
      (async () => {
          const result: EmbedOpResult = await embed([text]);
          if (result.ok) {
            storeEmbeddingInTx(memoryId, result.value.model, result.value.vectors[0]!, result.value.preprocess);
          } else {
            queuePendingWork(memoryId, "embed_failed");
          }
        })().catch(() => {
          queuePendingWork(memoryId, "embed_failed");
        }),
      );
  }

  return { ok: true, record, deduped: false };
}

export type SupersedeInput = {
  actor: PersonRow;
  oldRecord: IngestedRecord;
  text: string;
  category: string;
  tier: string;
  scope: "self" | "person" | "household";
  person?: string | null;
  subjectId?: string | null;
  source: string;
  importance: number;
  factConfidence?: number | null;
  confidenceEvidence?: Array<{ source: string; at: string; kind: string }>;
  evidence?: string | null;
  pinned?: boolean;
  sensitive?: boolean;
  offerWithheld?: boolean | null;
  childDisclosure?: "child_ok" | "teen_ok" | "adult_only";
  validFrom?: string | null;
  validTo?: string | null;
  dueAt?: string | null;
  precomputedEmbedding?: { space: string; vector: readonly number[]; preprocess: string };
  deviceId?: string | null;
};

export type SupersedeResult =
  | { ok: true; record: IngestedRecord }
  | { ok: false; status: number; error: string };

export function supersedeMemory(input: SupersedeInput): SupersedeResult {
  const text = input.text;
  const scope = input.scope;
  const person = scope === "person" ? (input.person ?? null) : null;
  const key = canonicalKey(text);

  if (detectCredential(text).detected) {
    return { ok: false, status: 400, error: CREDENTIAL_SAFE_MESSAGE };
  }

  if (scope === "self" && !isOwnerOrAdmin(input.actor)) {
    return { ok: false, status: 403, error: "only owner or admin may write self-scope memories" };
  }
  if (scope === "person") {
    if (!person) return { ok: false, status: 400, error: "person is required when scope is person" };
    if (person !== input.actor.id && !isOwnerOrAdmin(input.actor)) {
      return { ok: false, status: 403, error: "cannot write a memory scoped to another person" };
    }
  }

  const existing = findActiveByKey(scope, person, input.oldRecord.companionId, key);
  if (existing && existing.id !== input.oldRecord.id) {
    sqlite.transaction(() => {
      db.update(memoryRecords)
        .set({
          status: "superseded",
          supersededBy: existing.id,
          validTo: input.validTo ?? input.oldRecord.validTo,
          expiredAt: new Date().toISOString(),
          hlc: nextHlc(),
        })
        .where(eq(memoryRecords.id, input.oldRecord.id))
        .run();
    })();
    return { ok: true, record: existing };
  }

  if (canonicalKey(input.oldRecord.text) === key) {
    return { ok: true, record: input.oldRecord };
  }

  const recordKind = input.oldRecord.recordKind;
  const newCandidate = {
    recordKind,
    text,
    category: input.category,
    tier: input.tier,
    status: "active" as const,
    scope,
    person,
    companionId: input.oldRecord.companionId,
    subjectId: input.subjectId ?? null,
    source: input.source,
    factConfidence: input.factConfidence ?? null,
    confidenceEvidence: JSON.stringify(input.confidenceEvidence ?? []),
    evidence: input.evidence ?? input.oldRecord.evidence ?? null,
    conflictsWith: JSON.stringify([]),
    importance: input.importance,
    pinned: input.pinned ?? input.oldRecord.pinned,
    sensitive: input.sensitive ?? input.oldRecord.sensitive,
    // Withholding only ever accumulates: a merged record stays withheld once either side was.
    offerWithheld: input.offerWithheld === true || input.oldRecord.offerWithheld === true ? true : (input.offerWithheld ?? input.oldRecord.offerWithheld ?? null),
    factType: input.oldRecord.factType ?? null, beliefStatus: input.oldRecord.beliefStatus ?? null, origin: input.oldRecord.origin ?? null, cardinality: input.oldRecord.cardinality ?? null, derivedFrom: input.oldRecord.derivedFrom ?? null, blockedUntil: input.oldRecord.blockedUntil ?? null,
    childDisclosure: input.childDisclosure ?? (input.oldRecord.childDisclosure as "child_ok" | "teen_ok" | "adult_only"),
    childDisclosureSetBy: input.oldRecord.childDisclosureSetBy,
    childDisclosureSetAt: input.oldRecord.childDisclosureSetAt,
    validFrom: input.validFrom ?? input.oldRecord.validFrom,
    validTo: input.validTo ?? null,
    dueAt: input.dueAt ?? null,
    expiredAt: null,
    supersededBy: null,
    embeddingSpace: null,
    deletedAt: null,
    archivedReason: null,
    deviceId: input.oldRecord.deviceId,
    createdBy: input.oldRecord.createdBy,    discretion: null, discretionTopics: null, sourceKind: null, discretionOwner: null, audience: null, subjects: null,
    releaseAt: null, fadesAt: null, labelSource: null, lastSeenAt: null,
  };

  const result = supersedeInTx(input.oldRecord, newCandidate);
  if (!result.ok) return result;

  const memoryId = result.record.id;
  if (input.precomputedEmbedding) {
    storeEmbeddingInTx(memoryId, input.precomputedEmbedding.space, input.precomputedEmbedding.vector, input.precomputedEmbedding.preprocess);
  } else {
    trackBackgroundWork(
      (async () => {
          const res: EmbedOpResult = await embed([text]);
          if (res.ok) {
            storeEmbeddingInTx(memoryId, res.value.model, res.value.vectors[0]!, res.value.preprocess);
          } else {
            queuePendingWork(memoryId, "embed_failed");
          }
        })().catch(() => {
          queuePendingWork(memoryId, "embed_failed");
        }),
      );
  }

  return { ok: true, record: result.record };
}

export type DrainResult = { embedded: number; cleared: number; stillPending: number };

export async function drainPendingWork(): Promise<DrainResult> {
  const rows = db.select().from(pendingMemoryWork).all();
  let embedded = 0;
  let cleared = 0;
  let stillPending = 0;

  for (const row of rows) {
    if (row.reason === "dedupe_failed") {
      stillPending++;
      continue;
    }
    if (row.reason === "embed_failed") {
      const record = db
        .select()
        .from(memoryRecords)
        .where(eq(memoryRecords.id, row.memoryId))
        .get();
      if (!record || record.status !== "active") {
        clearPendingWork(row.memoryId);
        cleared++;
        continue;
      }
      try {
        const result: EmbedOpResult = await embed([record.text]);
        if (result.ok) {
          if (storeEmbeddingInTx(row.memoryId, result.value.model, result.value.vectors[0]!, result.value.preprocess)) {
            embedded++;
          } else {
            clearPendingWork(row.memoryId);
            cleared++;
          }
        } else {
          stillPending++;
        }
      } catch (err) {
        console.error(`[memoryIngestion] drain retry failed for ${row.memoryId}: ${(err as Error).message}`);
        stillPending++;
      }
    } else {
      clearPendingWork(row.memoryId);
      cleared++;
    }
  }

  return { embedded, cleared, stillPending };
}
