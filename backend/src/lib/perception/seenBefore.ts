// PERCEPT-49 (rule I13, as amended 2026-12-17): a face the robot has met before is known again as the same one, even though it belongs to nobody
// yet. The print is kept for up to 30 days, encrypted on the hub like every other print (the biometric_prints table, subject kind met_at_home,
// no person and no name), and kept through a restart. It says only "seen before", never who. An admin can see and forget these prints.
// With no owner in the household yet there is nobody to hold the consent, so the print stays in this process's memory and a restart forgets it.
import { and, asc, eq, isNull, isNotNull } from "drizzle-orm";
import { db } from "@/db";
import { biometricPrints, people } from "@/db/schema";
import { isOwnerOrAdmin } from "@/lib/access";
import { newBiometricPrintId } from "@/lib/id";
import { nextHlc } from "@/lib/hlc";
import { encryptSecret, decryptSecret } from "@/lib/secrets";
import { SFACE_MODEL_ID, SFACE_SHA256 } from "@/lib/faceModelPins";
import { faceCosine } from "@/lib/pictures/likeness/faces";
import { FACE_MATCH_THRESHOLD } from "@/lib/robotFaces";
import type { PersonRow } from "@/types";

/** How long a face is remembered, counted from its first sighting: 30 days. */
export const SEEN_BEFORE_TTL_MS = 30 * 24 * 60 * 60 * 1000;

/** The most faces kept at once. Past this the oldest are dropped. */
const SEEN_BEFORE_LIMIT = 200;

/** Subject id prefix of every unnamed face, so a reader can tell it from a named person's print. */
const UNNAMED = "unnamed-";

interface MemoryEntry { id: string; firstSeenAt: number; embedding: Float32Array }
const memory: MemoryEntry[] = [];
let counter = 0;

/** The person who holds the consent for prints with no person of their own: the first live owner. Null before the household has one. */
function holder(): string | null {
  return db.select({ id: people.id }).from(people).where(and(eq(people.role, "owner"), isNull(people.deletedAt))).orderBy(asc(people.createdAt)).get()?.id ?? null;
}

type UnnamedRow = typeof biometricPrints.$inferSelect;

function liveUnnamed(companion?: string | null): UnnamedRow[] {
  const own = companion === undefined ? undefined : companion === null ? isNull(biometricPrints.companionId) : eq(biometricPrints.companionId, companion);
  return db.select().from(biometricPrints)
    .where(and(eq(biometricPrints.subjectKind, "met_at_home"), eq(biometricPrints.modality, "face"), isNull(biometricPrints.personId), isNull(biometricPrints.deletedAt), own))
    .orderBy(asc(biometricPrints.createdAt)).all()
    .filter((row) => (row.subjectId ?? "").startsWith(UNNAMED));
}

function tombstone(id: string, at: string): void {
  db.update(biometricPrints).set({ embeddingEncrypted: null, deletedAt: at, updatedAt: at, hlc: nextHlc() }).where(eq(biometricPrints.id, id)).run();
}

function vectorOf(row: UnnamedRow): Float32Array | null {
  if (!row.embeddingEncrypted) return null;
  try { return Float32Array.from(JSON.parse(decryptSecret(row.embeddingEncrypted)) as number[]); } catch { return null; }
}

function memorySeen(embedding: Float32Array, now: number): { id: string; seenBefore: boolean } {
  for (let i = memory.length - 1; i >= 0; i--) if (now - memory[i]!.firstSeenAt > SEEN_BEFORE_TTL_MS) memory.splice(i, 1);
  let best: MemoryEntry | null = null;
  for (const entry of memory) {
    const score = faceCosine(embedding, entry.embedding);
    if (score >= FACE_MATCH_THRESHOLD && (best === null || score > faceCosine(embedding, best.embedding))) best = entry;
  }
  if (best) return { id: best.id, seenBefore: true };
  counter++;
  const id = `${UNNAMED}${counter}`;
  memory.push({ id, firstSeenAt: now, embedding });
  while (memory.length > SEEN_BEFORE_LIMIT) memory.shift();
  return { id, seenBefore: false };
}

/** PERCEPT-62: only the faces this companion has met are searched, and a new face is kept for this companion alone.
 * Look up one face vector among the faces already met. The best entry at or above FACE_MATCH_THRESHOLD is a match; otherwise this face joins
 * the store under a fresh id. */
export function seenBefore(companion: string | null, embedding: Float32Array, now = Date.now()): { id: string; seenBefore: boolean } {
  const consent = holder();
  if (!consent) return memorySeen(embedding, now);
  const at = new Date(now).toISOString();
  let rows = liveUnnamed(companion);
  for (const row of rows) if (now - Date.parse(row.createdAt) > SEEN_BEFORE_TTL_MS) tombstone(row.id, at);
  rows = rows.filter((row) => now - Date.parse(row.createdAt) <= SEEN_BEFORE_TTL_MS);
  let best: { row: UnnamedRow; score: number } | null = null;
  for (const row of rows) {
    const vector = vectorOf(row);
    if (!vector || vector.length !== embedding.length) continue;
    const score = faceCosine(embedding, vector);
    if (score >= FACE_MATCH_THRESHOLD && (best === null || score > best.score)) best = { row, score };
  }
  if (best) return { id: best.row.subjectId!, seenBefore: true };
  const id = `${UNNAMED}${newBiometricPrintId().slice(-10)}`;
  db.insert(biometricPrints).values({
    id: newBiometricPrintId(), personId: null, subjectKind: "met_at_home", subjectName: null, subjectId: id, modality: "face",
    modelId: SFACE_MODEL_ID, modelSha256: SFACE_SHA256, dim: embedding.length, embeddingEncrypted: encryptSecret(JSON.stringify(Array.from(embedding))),
    capturedBy: null, companionId: companion, consentAt: at, consentedByPersonId: consent, createdAt: at, updatedAt: at, deletedAt: null, hlc: nextHlc(),
  }).run();
  const live = liveUnnamed();
  for (const row of live.slice(0, Math.max(0, live.length - SEEN_BEFORE_LIMIT))) tombstone(row.id, at);
  return { id, seenBefore: false };
}

/** PERCEPT-50: an unnamed face was seen speaking a known voice, so its prints are this person's now. They stay on the hub (met_at_home
 * prints never sync to a robot) and go when the person is forgotten. */
export function nameUnnamedFace(id: string, personId: string): boolean {
  const at = new Date().toISOString();
  return db.update(biometricPrints).set({ personId, updatedAt: at, hlc: nextHlc() })
    .where(and(eq(biometricPrints.subjectId, id), eq(biometricPrints.subjectKind, "met_at_home"), eq(biometricPrints.modality, "face"), isNull(biometricPrints.personId), isNull(biometricPrints.deletedAt)))
    .returning({ id: biometricPrints.id }).all().length > 0;
}

/** The faces of people met at home that were named from their voice, for this companion only (PERCEPT-62). */
export function namedMetFaces(companion: string | null | undefined): Array<{ personId: string; embedding: Float32Array }> {
  const own = companion === undefined ? undefined : companion === null ? isNull(biometricPrints.companionId) : eq(biometricPrints.companionId, companion);
  return db.select({ print: biometricPrints }).from(biometricPrints)
    .innerJoin(people, and(eq(biometricPrints.personId, people.id), isNull(people.deletedAt)))
    .where(and(eq(biometricPrints.subjectKind, "met_at_home"), eq(biometricPrints.modality, "face"), isNotNull(biometricPrints.personId), isNull(biometricPrints.deletedAt), own))
    .all()
    .flatMap(({ print: row }) => {
      const embedding = vectorOf(row);
      return embedding ? [{ personId: row.personId!, embedding }] : [];
    });
}

/** Every unnamed face held, metadata only (never the vector). Owner or admin only. */
export function listUnnamedFaces(actor: PersonRow): { ok: true; faces: Array<{ id: string; firstSeenAt: string }> } | { ok: false; status: 403; error: string } {
  if (!isOwnerOrAdmin(actor)) return { ok: false, status: 403, error: "Only an owner or admin can see the faces the robot remembers" };
  return { ok: true, faces: liveUnnamed().map((row) => ({ id: row.subjectId!, firstSeenAt: row.createdAt })) };
}

/** Forget one unnamed face by its id, or every one when no id is given. Owner or admin only. Returns how many were forgotten. */
export function forgetUnnamedFaces(actor: PersonRow, id?: string): { ok: true; forgotten: number } | { ok: false; status: 403; error: string } {
  if (!isOwnerOrAdmin(actor)) return { ok: false, status: 403, error: "Only an owner or admin can forget the faces the robot remembers" };
  const at = new Date().toISOString();
  const rows = liveUnnamed().filter((row) => id === undefined || row.subjectId === id);
  for (const row of rows) tombstone(row.id, at);
  if (id === undefined) memory.length = 0;
  return { ok: true, forgotten: rows.length };
}

/** Test seam: forget what this process holds in memory, as a restart would. Stored prints are not touched. */
export function __resetSeenBeforeForTests(): void {
  memory.length = 0;
  counter = 0;
}
