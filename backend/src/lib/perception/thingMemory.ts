// PERCEPT-19 (rules I2 and I4): the thing store. A thing is words and a vector - what it is called, who made it, and the embedding that lets a
// capture match back to it - with everything encrypted at rest, nothing here a picture, and forgetting a real delete. Matching follows
// lib/placeMemory.ts: same model_id and model_sha256 or no comparison at all, since a different model is a different embedding space.
import { and, eq, isNull } from "drizzle-orm";
import { ThingRecord } from "@maipai/spec/gen/ts/thing-record.js";
import { db } from "@/db";
import { thingMemory } from "@/db/schema";
import { randomSuffix } from "@/lib/id";
import { nextHlc } from "@/lib/hlc";
import { decryptSecret, encryptSecret } from "@/lib/secrets";
import { getHouseholdSettingValue } from "@/lib/settings";
import { canonicalPlaceLabel } from "@/lib/placeLabels";

/** The household key that turns this on (settings/perceptionKeys.ts). Off until an admin says otherwise. */
const THING_MEMORY_KEY = "perception.thing_memory";

/** Cosine similarity at or above which a live vector counts as the remembered thing. Below it the thing stays unknown. */
export const THING_MATCH_THRESHOLD = 0.85;

export interface ThingFingerprint {
  model_id: string;
  model_sha256: string;
  dim: number;
  embedding: number[];
}

interface Detail {
  kind: string;
  brand: string | null;
  model: string | null;
  facts: Array<{ text: string; learned_at: string }>;
  provenance: { source: string; at: string };
}

/** Matches spec/schemas/thing-record.schema.json's `^thing-[a-z0-9]{6,}$`, the same way lib/placeMemory.ts mints its own ids. */
function newThingId(): string {
  return `thing-${randomSuffix(10)}`;
}

function enabled(): boolean {
  return getHouseholdSettingValue(THING_MEMORY_KEY) === true;
}

function encode(value: unknown): string {
  return encryptSecret(JSON.stringify(value));
}

function decode<T>(value: string): T | null {
  try {
    return JSON.parse(decryptSecret(value)) as T;
  } catch {
    return null;
  }
}

export function cosine(a: number[], b: number[]): number {
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    dot += a[i]! * b[i]!;
    na += a[i]! * a[i]!;
    nb += b[i]! * b[i]!;
  }
  if (na === 0 || nb === 0) return 0;
  return dot / (Math.sqrt(na) * Math.sqrt(nb));
}

function recordOf(row: typeof thingMemory.$inferSelect, fingerprint: ThingFingerprint | null): ThingRecord | null {
  const detail = decode<Detail>(row.detailEncrypted);
  if (!detail) return null;
  return ThingRecord.parse({
    id: row.id,
    kind: detail.kind,
    brand: detail.brand,
    model: detail.model,
    provenance: detail.provenance,
    facts: detail.facts,
    fingerprint,
    created_at: row.createdAt,
    updated_at: row.updatedAt,
    deleted_at: null,
    hlc: row.hlc,
  });
}

/** Remember one thing. Null, and nothing written, while the household setting is off. */
export function rememberThing(input: { companion: string | null; kind: string; brand?: string | null; model?: string | null; source: string; at: string; fingerprint: ThingFingerprint; facts?: string[] }): ThingRecord | null {
  if (!enabled()) return null;
  // A vector of another length than it says would be compared on its shared prefix only, and could name the wrong thing.
  if (input.fingerprint.embedding.length !== input.fingerprint.dim) return null;
  const now = new Date().toISOString();
  const rows = db.select().from(thingMemory).where(and(eq(thingMemory.modelId, input.fingerprint.model_id), eq(thingMemory.modelSha256, input.fingerprint.model_sha256), eq(thingMemory.dim, input.fingerprint.dim), input.companion === null ? isNull(thingMemory.companionId) : eq(thingMemory.companionId, input.companion))).all();
  let best: { row: (typeof rows)[number]; detail: Detail; score: number } | null = null;
  for (const row of rows) {
    const detail = decode<Detail>(row.detailEncrypted);
    const embedding = decode<number[]>(row.embeddingEncrypted);
    if (!detail || !embedding || canonicalPlaceLabel(detail.kind) !== canonicalPlaceLabel(input.kind)) continue;
    const score = cosine(input.fingerprint.embedding, embedding);
    if (score >= THING_MATCH_THRESHOLD && (!best || score > best.score)) best = { row, detail, score };
  }
  if (best) {
    const facts = [...best.detail.facts];
    for (const text of input.facts ?? []) if (!facts.some((fact) => fact.text === text)) facts.push({ text, learned_at: input.at });
    const detail: Detail = {
      kind: best.detail.kind,
      brand: best.detail.brand ?? input.brand ?? null,
      model: best.detail.model ?? input.model ?? null,
      facts,
      provenance: { source: input.source, at: input.at },
    };
    const hlc = nextHlc();
    db.update(thingMemory).set({ detailEncrypted: encode(detail), embeddingEncrypted: encode(input.fingerprint.embedding), updatedAt: now, hlc }).where(eq(thingMemory.id, best.row.id)).run();
    return recordOf({ ...best.row, detailEncrypted: encode(detail), embeddingEncrypted: encode(input.fingerprint.embedding), updatedAt: now, hlc }, input.fingerprint);
  }
  const record = ThingRecord.parse({
    id: newThingId(),
    kind: input.kind,
    brand: input.brand ?? null,
    model: input.model ?? null,
    provenance: { source: input.source, at: input.at },
    facts: (input.facts ?? []).map((text) => ({ text, learned_at: input.at })),
    fingerprint: input.fingerprint,
    created_at: input.at,
    updated_at: now,
    deleted_at: null,
    hlc: nextHlc(),
  });
  const detail: Detail = { kind: record.kind, brand: record.brand, model: record.model, facts: record.facts, provenance: record.provenance };
  db.insert(thingMemory)
    .values({
      id: record.id,
      companionId: input.companion,
      detailEncrypted: encode(detail),
      embeddingEncrypted: encode(record.fingerprint!.embedding),
      modelId: record.fingerprint!.model_id,
      modelSha256: record.fingerprint!.model_sha256,
      dim: record.fingerprint!.dim,
      createdAt: record.created_at,
      updatedAt: record.updated_at,
      hlc: record.hlc,
    })
    .run();
  return record;
}

/** PERCEPT-62: what is remembered is kept for the companion it was taught to (`companion`, null for no companion), and only that companion's
 * things are compared; no other companion, chat or robot ever reads it. The admin list and forget below see everything.
 * The remembered thing a live vector matches best, or null: only rows of the same model and sha and dim are compared, and the best cosine has
 * to reach THING_MATCH_THRESHOLD. When `kind` is given, only remembered things of that kind can match. Null while the setting is off. */
export function recallThing(companion: string | null, vector: number[], modelId: string, modelSha256: string, kind?: string): ThingRecord | null {
  if (!enabled()) return null;
  const rows = db.select().from(thingMemory)
    .where(and(eq(thingMemory.modelId, modelId), eq(thingMemory.modelSha256, modelSha256), eq(thingMemory.dim, vector.length), companion === null ? isNull(thingMemory.companionId) : eq(thingMemory.companionId, companion)))
    .all();
  let best: { row: (typeof rows)[number]; score: number } | null = null;
  for (const row of rows) {
    const stored = decode<number[]>(row.embeddingEncrypted);
    if (!stored || stored.length !== vector.length) continue;
    if (kind !== undefined) {
      const detail = decode<Detail>(row.detailEncrypted);
      if (!detail || detail.kind !== kind) continue;
    }
    const score = cosine(vector, stored);
    if (score >= THING_MATCH_THRESHOLD && (best === null || score > best.score)) best = { row, score };
  }
  if (!best) return null;
  const stored = decode<number[]>(best.row.embeddingEncrypted)!;
  return recordOf(best.row, { model_id: best.row.modelId, model_sha256: best.row.modelSha256, dim: best.row.dim, embedding: stored });
}

/** The fact a taught logo carries when its mark could be put into words (perception/logoMark.ts). */
export const MARK_FACT = "Mark shape: ";

/** This companion's taught logos that have a described mark, newest first and at most eight (PERCEPT-27, PERCEPT-62). Empty while off. */
export function rememberedMarks(companion: string | null): Array<{ name: string; shape: string }> {
  if (!enabled()) return [];
  const rows = db.select().from(thingMemory).where(companion === null ? isNull(thingMemory.companionId) : eq(thingMemory.companionId, companion)).all();
  const marks: Array<{ name: string; shape: string }> = [];
  for (const row of rows.sort((a, b) => b.createdAt.localeCompare(a.createdAt))) {
    const detail = decode<Detail>(row.detailEncrypted);
    const fact = detail?.kind === "logo" ? detail.facts.find((entry) => entry.text.startsWith(MARK_FACT)) : undefined;
    if (detail?.brand && fact) marks.push({ name: detail.brand, shape: fact.text.slice(MARK_FACT.length) });
  }
  return marks.slice(0, 8);
}

/** Everything the admin page shows. Fingerprints are never returned, so a list carries names and facts only. */
export function listThings(): ThingRecord[] {
  const out: ThingRecord[] = [];
  for (const row of db.select().from(thingMemory).all()) {
    const record = recordOf(row, null);
    if (record) out.push(record);
  }
  return out;
}

/** Forget one thing for good. True when a row went away. */
export function forgetThing(id: string): boolean {
  return db.delete(thingMemory).where(eq(thingMemory.id, id)).returning({ id: thingMemory.id }).all().length > 0;
}

/** Forget every thing for good. */
export function forgetAllThings(): void {
  db.delete(thingMemory).run();
}
