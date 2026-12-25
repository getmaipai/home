import { MemoryRecord } from "@maipai/spec/gen/ts/memory-record.js";
import type { MemoryRecordRow } from "@/types";

// Same discipline as lib/personShape.ts, applied from the start this
// time (that file's bug is the reason this exists on day one instead of
// after a bug report): every response goes through here, converting
// Drizzle's camelCase row to the spec's snake_case MemoryRecord shape AND
// validating it by parsing through the generated Zod schema.
export function toMemoryRecord(row: MemoryRecordRow): MemoryRecord {
  return MemoryRecord.parse({
    id: row.id,
    record_kind: row.recordKind,
    text: row.text,
    category: row.category,
    tier: row.tier,
    status: row.status,
    scope: row.scope,
    person: row.person,
    companion_id: row.companionId ?? null,
    created_by: row.createdBy ?? null,
    evidence: row.evidence ?? null,
    device_id: row.deviceId ?? null,
    subject_id: row.subjectId ?? null,
    source: row.source,
    fact_confidence: row.factConfidence ?? null,
    confidence_evidence: JSON.parse(row.confidenceEvidence || "[]").map((entry: { source: string; at: string; kind: string; observed_at?: string }) => entry.observed_at ? entry : ({ source_id: entry.source, source_person_id: null, kind: entry.kind === "web" ? "corroboration" : "initial_assertion", observed_at: entry.at })),
    // CL-FOUNDATION: learning fields, null on rows written before them (spec 0.1.610).
    fact_type: row.factType ?? null,
    belief_status: row.beliefStatus ?? null,
    origin: row.origin ?? null,
    cardinality: row.cardinality ?? null,
    derived_from: row.derivedFrom ? JSON.parse(row.derivedFrom) : null,
    blocked_until: row.blockedUntil ?? null,
    conflicts_with: JSON.parse(row.conflictsWith || "[]"),
    importance: row.importance,
    pinned: row.pinned,
    sensitive: row.sensitive,
    offer_withheld: row.offerWithheld ?? null,
    archived_reason: row.archivedReason ?? null,
    uses: row.uses,
    created_at: row.createdAt,
    last_used_at: row.lastUsedAt,
    valid_from: row.validFrom,
    valid_to: row.validTo,
    due_at: row.dueAt,
    expired_at: row.expiredAt,
    superseded_by: row.supersededBy,
    embedding_space: row.embeddingSpace,
    hlc: row.hlc,
    deleted_at: row.deletedAt,
    child_disclosure: row.childDisclosure ?? null,
    child_disclosure_set_by: row.childDisclosureSetBy ?? null,
    child_disclosure_set_at: row.childDisclosureSetAt ?? null,
  });
}
