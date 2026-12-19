// FACE-01: enrollment is always hub-owned (CLAUDE.md-level product
// decision, 2026-09-28, confirmed explicitly with Jesse) - a capture
// surface (a bot, a browser) sends the embedding here, it never creates
// its own print. One row per accepted sample (an iOS-Face-ID-style
// coverage-grid enrollment makes several: frontal/left/right/up/down),
// never one row per person holding an array inside it, so a single bad
// sample can be revoked alone without touching the rest.
//
// The embedding never leaves this module in the clear except through the
// one sanctioned exit below: encrypted at rest (lib/secrets.ts, the
// reversible module - matching needs the plaintext vector back), the same
// treatment a credential hash gets. Never included in the ordinary
// list/create/delete responses below - FACE-03 (2026-09-28) adds the one
// sanctioned exception: GET
// /api/biometric-prints/sync (routes/biometricPrints.ts), gated by
// requireDeviceSession("robot", "camera") (middleware/auth.ts) so only a
// paired robot device's own session, never a plain person session, can
// read it. Everywhere else, only a matcher running server-side ever calls
// decryptSecret() on it.
//
// Consent: a child never consents for themself. Teen consent must come
// directly from that teen, not an administrator acting on their behalf.
// Guests are not eligible for enrollment. Adults may enroll themselves,
// while enrolling another person needs the usual owner/admin authority.
import { and, eq, inArray, isNull } from "drizzle-orm";
import { db } from "@/db";
import { biometricPrints, people } from "@/db/schema";
import { newBiometricPrintId, newPersonId } from "@/lib/id";
import { nextHlc } from "@/lib/hlc";
import { encryptSecret, decryptSecret } from "@/lib/secrets";
import { VISION_WATCH_KEY, getSettingValueForPerson } from "@/lib/settings";
import { canManage } from "@/lib/personLifecycle";
import { isOwnerOrAdmin } from "@/lib/access";
import { isGuestRole } from "@/lib/audience";
import { SFACE_DIM, SFACE_MODEL_ID, SFACE_SHA256 } from "@/lib/faceModelPins";
import { requireAdultActor } from "@/lib/perception/cameraSource";
import { PERFORMER_THRESHOLD } from "@/lib/perception/performer";
import { faceCosine } from "@/lib/pictures/likeness/faces";
import type { PersonRow } from "@/types";
import { validateBiometricPrint } from "@maipai/spec/records/ts/validate.js";
import { BiometricPrint } from "@maipai/spec/gen/ts/biometric-print.js";
import type { BiometricPrint as BiometricPrintT } from "@maipai/spec/gen/ts/biometric-print.js";

export type OpResult<T> = { ok: true; status: 200 | 201; value: T } | { ok: false; status: 400 | 403 | 404; error: string };

type PrintRow = typeof biometricPrints.$inferSelect;

/** Never includes the embedding - see this file's own header. */
export type BiometricPrintSummary = Omit<BiometricPrintT, "embedding">;

// The only model/hash pairs a print may claim, so a write can't silently
// point at a model nobody actually verified provenance for (this
// repo's own "download, don't vendor" discipline, applied to what a
// caller is allowed to assert about a model it doesn't ship). Voice
// (CAM++, hub-side per the design record) has no verified pin yet -
// added here the day that lands, never assumed.
const KNOWN_MODELS: Record<string, { modality: "face" | "voice"; sha256: string; dim: number }> = {
  [SFACE_MODEL_ID]: { modality: "face", sha256: SFACE_SHA256, dim: SFACE_DIM },
  "nemo-titanet-small-v1": { modality: "voice", sha256: "ad4a1802485d8b34c722d2a9d04249662f2ece5d28a7a039063ca22f515a789e", dim: 192 },
};

/** The three subject kinds the spec record allows. A print written before PERCEPT-07 reads as "household". */
type SubjectKind = "household" | "met_at_home" | "performer";

function toSummary(row: PrintRow): BiometricPrintSummary {
  return {
    id: row.id,
    // A performer print has no people row: its own stable `person-...` id lives in subject_id instead.
    person_id: row.personId ?? row.subjectId ?? "",
    subject_kind: (row.subjectKind as SubjectKind) ?? "household",
    modality: row.modality as "face" | "voice",
    model_id: row.modelId,
    model_sha256: row.modelSha256,
    dim: row.dim,
    captured_by: row.capturedBy ?? null,
    consent_at: row.consentAt,
    consented_by_person_id: row.consentedByPersonId,
    subject_name: row.subjectName ?? undefined,
    created_at: row.createdAt,
    updated_at: row.updatedAt,
    deleted_at: row.deletedAt,
    hlc: row.hlc,
  };
}

// Reuses personLifecycle.ts's own canManage() (self-or-MANAGEABLE_BY)
// rather than re-deriving that rule a second time - a code review
// (2026-09-28) found it hand-reimplemented here and in
// deleteBiometricPrint(), which would silently drift if canManage() ever
// grows its own carve-outs (its own comment notes birthdate/localOnly
// already needed one).
function canConsentFor(actor: PersonRow, target: { id: string; role: string }): boolean {
  if (target.role === "child" && actor.id === target.id) return false;
  if (target.role === "teen" && actor.id !== target.id) return false;
  if (target.role === "guest") return false;
  return canManage(actor, target);
}

function eligibleForRobotSync(role: string): boolean {
  // Teen and guest face records may predate the consent gate. They remain
  // stored for revocation/audit purposes but must never reach robot sync.
  return role !== "teen" && role !== "guest";
}

export interface BiometricPrintCreate {
  person_id: string;
  model_id: string;
  embedding: number[];
  captured_by?: string | null;
}

/** What a performer enrollment carries: the name the companion says out loud, and the vector for it. */
export interface PerformerPrintInput {
  name: string;
  embedding: Float32Array | number[];
}

// A db handle or a transaction handle: the same insert/update surface, so
// the tombstone and insert helpers below serve both the single-print
// routes (plain db) and the batch enrollment (one transaction).
type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
type Writer = typeof db | Tx;

function findTarget(personId: string): { id: string; role: string } | undefined {
  return db.select({ id: people.id, role: people.role }).from(people).where(and(eq(people.id, personId), isNull(people.deletedAt))).get() as
    | { id: string; role: string }
    | undefined;
}

/** Validates one sample against the allow-list and the spec, and builds the
 * full spec record (consent stamped from the actor, a fresh hlc). Pure: it
 * writes nothing, so a batch can validate every sample before saving any. */
function buildPrint(actor: PersonRow, input: BiometricPrintCreate, now: string): OpResult<BiometricPrintT> {
  const known = KNOWN_MODELS[input.model_id];
  if (!known) return { ok: false, status: 400, error: `Unknown biometric model "${input.model_id}"` };
  if (input.embedding.length !== known.dim) return { ok: false, status: 400, error: `${input.model_id} embeddings must have ${known.dim} dimensions` };

  const candidate: BiometricPrintT = {
    id: newBiometricPrintId(),
    person_id: input.person_id,
    subject_kind: "household",
    modality: known.modality,
    model_id: input.model_id,
    model_sha256: known.sha256,
    dim: known.dim,
    embedding: input.embedding,
    captured_by: input.captured_by ?? null,
    consent_at: now,
    consented_by_person_id: actor.id,
    created_at: now,
    updated_at: now,
    deleted_at: null,
    hlc: nextHlc(),
  };
  const parsed = BiometricPrint.safeParse(candidate);
  if (!parsed.success) return { ok: false, status: 400, error: parsed.error.message };
  const problems = validateBiometricPrint(parsed.data);
  if (problems.length > 0) return { ok: false, status: 400, error: problems.join("; ") };
  return { ok: true, status: 201, value: parsed.data };
}

function insertPrint(writer: Writer, print: BiometricPrintT): void {
  writer
    .insert(biometricPrints)
    .values({
      id: print.id,
      personId: print.person_id,
      subjectKind: print.subject_kind,
      subjectName: print.subject_name ?? null,
      modality: print.modality,
      modelId: print.model_id,
      modelSha256: print.model_sha256,
      dim: print.dim,
      embeddingEncrypted: encryptSecret(JSON.stringify(print.embedding)),
      capturedBy: print.captured_by,
      consentAt: print.consent_at,
      consentedByPersonId: print.consented_by_person_id,
      createdAt: print.created_at,
      updatedAt: print.updated_at,
      deletedAt: null,
      hlc: print.hlc,
    })
    .run();
}

/** Insert one performer print with its own stable `person-...` id in subject_id and person_id left NULL, so the foreign key stays free of a
 * people row that does not exist. Returns the fresh subject id. */
function insertPerformerPrint(writer: Writer, print: BiometricPrintT, subjectId: string): void {
  writer
    .insert(biometricPrints)
    .values({
      id: print.id,
      personId: null,
      subjectKind: print.subject_kind,
      subjectName: print.subject_name ?? null,
      subjectId,
      modality: print.modality,
      modelId: print.model_id,
      modelSha256: print.model_sha256,
      dim: print.dim,
      embeddingEncrypted: encryptSecret(JSON.stringify(print.embedding)),
      capturedBy: print.captured_by,
      consentAt: print.consent_at,
      consentedByPersonId: print.consented_by_person_id,
      createdAt: print.created_at,
      updatedAt: print.updated_at,
      deletedAt: null,
      hlc: print.hlc,
    })
    .run();
}

/** The one tombstone: embedding scrubbed, deletedAt and updatedAt set, a
 * fresh hlc per row so sync and revocation stay correct. Used by revoking
 * one print and by a replacing enrollment alike. */
function tombstonePrint(writer: Writer, printId: string, now: string): void {
  writer.update(biometricPrints).set({ embeddingEncrypted: null, deletedAt: now, updatedAt: now, hlc: nextHlc() }).where(eq(biometricPrints.id, printId)).run();
}

function consentError(target: { role: string }): { ok: false; status: 403; error: string } {
  return {
    ok: false,
    status: 403,
    error: target.role === "child" ? "Only an owner or admin can consent to enroll a child's biometric print" : "Not allowed to enroll a biometric print for this person",
  };
}

export function createBiometricPrint(actor: PersonRow, input: BiometricPrintCreate): OpResult<BiometricPrintSummary> {
  const target = findTarget(input.person_id);
  if (!target) return { ok: false, status: 400, error: "person_id does not name an existing person" };
  if (!KNOWN_MODELS[input.model_id]) return { ok: false, status: 400, error: `Unknown biometric model "${input.model_id}"` };
  if (!canConsentFor(actor, target)) return consentError(target);

  const built = buildPrint(actor, input, new Date().toISOString());
  if (!built.ok) return built;
  insertPrint(db, built.value);

  const { embedding: _embedding, ...summary } = built.value;
  return { ok: true, status: 201, value: summary };
}

export interface BiometricEnrollmentInput {
  person_id: string;
  model_id: string;
  samples: Array<{ embedding: number[]; captured_by?: string | null }>;
  /** Default true: the new set replaces the person's previous face set. */
  replace?: boolean;
}

/** FACE-02Q (#201): save a whole enrollment in one transaction and, unless
 * `replace` is false, tombstone the person's previous live face prints in
 * the same transaction. Every sample is validated before anything is
 * written, and a write error rolls the transaction back, so a failed batch
 * never leaves the person with fewer prints than before.
 *
 * What is replaced: every live print of the person with modality "face",
 * whatever its model_id. An older face model's prints live in a different
 * embedding space from the new set, so keeping them would leave dead
 * weight the matcher must refuse anyway (and a robot would keep syncing
 * it); a person who re-enrolls means "these are my face". Voice prints
 * (modality "voice") and other people's prints are never touched.
 *
 * Same authorization as create: the actor must be allowed to consent for
 * this person (never a child for themself). */
export function enrollBiometricPrints(actor: PersonRow, input: BiometricEnrollmentInput): OpResult<{ prints: BiometricPrintSummary[]; replaced: number }> {
  const target = findTarget(input.person_id);
  if (!target) return { ok: false, status: 400, error: "person_id does not name an existing person" };
  if (!KNOWN_MODELS[input.model_id]) return { ok: false, status: 400, error: `Unknown biometric model "${input.model_id}"` };
  if (input.samples.length === 0) return { ok: false, status: 400, error: "An enrollment needs at least one sample" };
  if (!canConsentFor(actor, target)) return consentError(target);

  const now = new Date().toISOString();
  const built: BiometricPrintT[] = [];
  for (const sample of input.samples) {
    const one = buildPrint(actor, { person_id: input.person_id, model_id: input.model_id, embedding: sample.embedding, captured_by: sample.captured_by }, now);
    if (!one.ok) return one;
    built.push(one.value);
  }

  const replace = input.replace ?? true;
  const replaced = db.transaction((tx) => {
    let count = 0;
    if (replace) {
      const old = tx
        .select({ id: biometricPrints.id })
        .from(biometricPrints)
        .where(and(eq(biometricPrints.personId, input.person_id), eq(biometricPrints.modality, "face"), isNull(biometricPrints.deletedAt)))
        .all();
      for (const row of old) tombstonePrint(tx, row.id, now);
      count = old.length;
    }
    for (const print of built) insertPrint(tx, print);
    return count;
  });

  return { ok: true, status: 201, value: { prints: built.map(({ embedding: _e, ...summary }) => summary), replaced } };
}

/** Metadata only - see this file's own header on why the embedding never
 * comes back out through here. Gated the same way create is (self, or
 * MANAGEABLE_BY authority over the target's role): a code review
 * (2026-09-28) found this list ungated entirely, letting any signed-in
 * household member - a guest, a teen, anyone - read who was
 * biometrically enrolled, by whom and when, for every other person in
 * the household. No child carve-out here (unlike consent): reading
 * one's OWN enrollment metadata is always allowed regardless of role. */
export function listBiometricPrints(actor: PersonRow, personId: string): OpResult<BiometricPrintSummary[]> {
  const target = db.select({ id: people.id, role: people.role }).from(people).where(and(eq(people.id, personId), isNull(people.deletedAt))).get() as
    | { id: string; role: string }
    | undefined;
  if (!target) return { ok: false, status: 400, error: "personId does not name an existing person" };
  if (!canManage(actor, target)) return { ok: false, status: 403, error: "Not allowed to see this person's biometric prints" };

  const rows = db
    .select()
    .from(biometricPrints)
    .where(and(eq(biometricPrints.personId, personId), eq(biometricPrints.subjectKind, "household"), isNull(biometricPrints.deletedAt)))
    .all() as PrintRow[];
  return { ok: true, status: 200, value: rows.map(toSummary) };
}

/** The plaintext embedding, for a matcher only - never routed to an API
 * response. Returns null for a tombstoned print (embedding scrubbed) or
 * one that doesn't exist. */
export function decryptBiometricPrintEmbedding(printId: string): number[] | null {
  const row = db.select().from(biometricPrints).where(eq(biometricPrints.id, printId)).get() as PrintRow | undefined;
  if (!row || !row.embeddingEncrypted) return null;
  return JSON.parse(decryptSecret(row.embeddingEncrypted)) as number[];
}

/** Matcher-only read, constrained in SQL to this person's live voice prints. */
export function decryptVoicePrintEmbeddingsForPerson(personId: string): number[][] {
  const rows = db.select().from(biometricPrints).where(and(eq(biometricPrints.personId, personId), eq(biometricPrints.modality, "voice"), eq(biometricPrints.subjectKind, "household"), isNull(biometricPrints.deletedAt))).all() as PrintRow[];
  return rows.flatMap((row) => row.embeddingEncrypted ? [JSON.parse(decryptSecret(row.embeddingEncrypted)) as number[]] : []);
}

/** Fresh count of this person's live voice prints; does not read embeddings. */
export function countLiveVoicePrintsForPerson(personId: string): number {
  return db.select({ id: biometricPrints.id }).from(biometricPrints)
    .where(and(eq(biometricPrints.personId, personId), eq(biometricPrints.modality, "voice"), eq(biometricPrints.subjectKind, "household"), isNull(biometricPrints.deletedAt))).all().length;
}

/** Store one newly consented voice sample, reusing the same consent rules as face enrollment. */
export function enrollVoiceSample(actor: PersonRow, personId: string, embedding: number[]): OpResult<BiometricPrintSummary> {
  const target = findTarget(personId);
  if (!target) return { ok: false, status: 400, error: "person_id does not name an existing person" };
  if (!canConsentFor(actor, target)) return consentError(target);
  const current = db.select({ id: biometricPrints.id }).from(biometricPrints).where(and(eq(biometricPrints.personId, personId), eq(biometricPrints.modality, "voice"), eq(biometricPrints.subjectKind, "household"), isNull(biometricPrints.deletedAt))).all();
  if (current.length >= 8) return { ok: false, status: 400, error: "A person can save up to 8 voice samples" };
  const built = buildPrint(actor, { person_id: personId, model_id: "nemo-titanet-small-v1", embedding }, new Date().toISOString());
  if (!built.ok) return built;
  insertPrint(db, built.value);
  const { embedding: _embedding, ...summary } = built.value;
  return { ok: true, status: 201, value: summary };
}

/** PERCEPT-29 (rule I12): one voice sample for a person met at home. A guest is the record a met-at-home name lands on, and guests are outside
 * the ordinary consent rules above, so this path carries no permission check beyond the role itself: only a guest may hold one. Reuses the same
 * model allow-list, validation and tombstone helpers as every other voice print. */
export function enrollMetVoicePrint(actor: PersonRow, personId: string, embedding: number[], companion: string | null): OpResult<BiometricPrintSummary> {
  const target = findTarget(personId);
  if (!target) return { ok: false, status: 400, error: "person_id does not name an existing person" };
  if (!isGuestRole(target.role)) return { ok: false, status: 403, error: "A met-at-home voice print belongs to a guest profile" };
  const built = buildPrint(actor, { person_id: personId, model_id: "nemo-titanet-small-v1", embedding }, new Date().toISOString());
  if (!built.ok) return built;
  insertPrint(db, built.value);
  // PERCEPT-62: a person met at home is met by one companion, and only that companion matches the print.
  db.update(biometricPrints).set({ companionId: companion }).where(eq(biometricPrints.id, built.value.id)).run();
  const { embedding: _embedding, ...summary } = built.value;
  return { ok: true, status: 201, value: summary };
}

/** Consent preflight so callers do not send audio to Stack for an ineligible enrollment. */
export function canEnrollVoiceSample(actor: PersonRow, personId: string): OpResult<true> {
  const target = findTarget(personId);
  if (!target) return { ok: false, status: 400, error: "person_id does not name an existing person" };
  return canConsentFor(actor, target) ? { ok: true, status: 200, value: true } : consentError(target);
}

export function deleteVoicePrintsForPerson(actor: PersonRow, personId: string): OpResult<{ success: true }> {
  const target = findTarget(personId);
  if (!target) return { ok: false, status: 400, error: "person_id does not name an existing person" };
  if (!canManage(actor, target)) return { ok: false, status: 403, error: "Not allowed to revoke this person's biometric prints" };
  const rows = db.select({ id: biometricPrints.id }).from(biometricPrints).where(and(eq(biometricPrints.personId, personId), eq(biometricPrints.modality, "voice"), eq(biometricPrints.subjectKind, "household"), isNull(biometricPrints.deletedAt))).all();
  const now = new Date().toISOString();
  for (const row of rows) tombstonePrint(db, row.id, now);
  return { ok: true, status: 200, value: { success: true } };
}

export function deleteVoiceBiometricPrint(actor: PersonRow, printId: string): OpResult<{ success: true }> {
  const row = db.select().from(biometricPrints).where(and(eq(biometricPrints.id, printId), eq(biometricPrints.modality, "voice"), eq(biometricPrints.subjectKind, "household"), isNull(biometricPrints.deletedAt))).get() as PrintRow | undefined;
  if (!row) return { ok: false, status: 404, error: "No such voice print" };
  if (actor.id !== row.personId) {
    const target = db.select({ id: people.id, role: people.role }).from(people).where(eq(people.id, row.personId!)).get() as { id: string; role: string } | undefined;
    if (!target || !canManage(actor, target)) return { ok: false, status: 403, error: "Not allowed to revoke this voice print" };
  }
  tombstonePrint(db, printId, new Date().toISOString());
  return { ok: true, status: 200, value: { success: true } };
}

/** Revoking one's OWN print is always allowed regardless of role
 * (including a child, who could not have consented to it themself in
 * the first place) - withdrawal is safety-positive, not a new
 * capability being granted, so it isn't gated the same way creation is.
 * Revoking someone ELSE's needs the same MANAGEABLE_BY authority as
 * creation. */
export function deleteBiometricPrint(actor: PersonRow, printId: string): OpResult<{ success: true }> {
  const row = db.select().from(biometricPrints).where(and(eq(biometricPrints.id, printId), eq(biometricPrints.subjectKind, "household"), isNull(biometricPrints.deletedAt))).get() as PrintRow | undefined;
  if (!row) return { ok: false, status: 404, error: "No such biometric print" };

  if (actor.id !== row.personId) {
    const target = db.select({ id: people.id, role: people.role }).from(people).where(eq(people.id, row.personId!)).get() as { id: string; role: string } | undefined;
    if (!target || !canManage(actor, target)) return { ok: false, status: 403, error: "Not allowed to revoke this biometric print" };
  }

  tombstonePrint(db, printId, new Date().toISOString());
  return { ok: true, status: 200, value: { success: true } };
}

/** FACE-03: every live face print, decrypted, as full spec records - the
 * one sanctioned exit for the plaintext embedding this file's own header
 * names, called only from GET /api/biometric-prints/sync
 * (routes/biometricPrints.ts) behind requireDeviceSession("robot"), never
 * reachable from a plain person session. A wholesale snapshot (every live
 * print, not a delta), per the FACE-03 design record: the payload is
 * tiny, and wholesale replacement makes revocation complete by
 * construction (a revoked print is simply absent).
 *
 * Voice prints are filtered out explicitly, not just left for the caller
 * to ignore: `bot`'s own design docs are explicit that a Reachy Mini or a
 * browser never receives one (models design §5), and this is the only
 * hub-side route that could ever leak one to a device - the filter is a
 * real privacy invariant, not an arbitrary scope cut. A tombstoned print
 * (deletedAt set, embeddingEncrypted scrubbed to null) is excluded by the
 * same isNull(deletedAt) filter every other live-print read in this file
 * already uses; because of that, every row this query returns is
 * guaranteed to still have an embedding to decrypt. */
export type VisionWatchLevel = "off" | "presence" | "identify";

/** A person's own `person.vision.watch` (FACE-WATCH-01). Anything the registry would not accept reads as the
 * registry default, `presence`: the robot then names nobody, which is the safe direction. */
export function visionWatchOf(personId: string): VisionWatchLevel {
  const value = getSettingValueForPerson(personId, VISION_WATCH_KEY);
  return value === "off" || value === "identify" ? value : "presence";
}

/** Every live face print whose person may reach a robot, with the owner's role. One definition for the
 * print sync and the roster feed, so the two never disagree about who a robot may know. */
function liveRobotFaceRows(): Array<{ print: PrintRow; personRole: string }> {
  const rows = db
    .select({ print: biometricPrints, personRole: people.role })
    .from(biometricPrints)
    .innerJoin(people, eq(biometricPrints.personId, people.id))
    .where(and(eq(biometricPrints.modality, "face"), eq(biometricPrints.subjectKind, "household"), isNull(biometricPrints.deletedAt), isNull(people.deletedAt)))
    .all();
  return rows.filter(({ personRole }) => eligibleForRobotSync(personRole));
}

/** The people a robot may be told about: those with a live, robot-eligible face print. */
export function listRobotKnownPersonIds(): string[] {
  const ids = liveRobotFaceRows().map(({ print }) => print.personId).filter((id): id is string => Boolean(id));
  return [...new Set(ids)];
}

/** Each entry also carries the print owner's own `vision_watch` (an additive field, not part of the spec's
 * BiometricPrint record): the robot takes the stricter of this and the device's `robot.camera.watch_level`. */
export function listPrintsForSync(): Array<BiometricPrintT & { vision_watch: VisionWatchLevel }> {
  const watch = new Map<string, VisionWatchLevel>();
  return liveRobotFaceRows().map(({ print: row }) => {
    const personId = row.personId!;
    if (!watch.has(personId)) watch.set(personId, visionWatchOf(personId));
    return {
      ...toSummary(row),
      vision_watch: watch.get(personId)!,
      // Safe: a live (deletedAt IS NULL) row always still has its embedding -
      // only the tombstone path (above) ever nulls embeddingEncrypted, and
      // it sets deletedAt in the same write.
      embedding: JSON.parse(decryptSecret(row.embeddingEncrypted!)) as number[],
    };
  });
}

// PERCEPT-28: the performer store. A performer is a public figure recognised on a screen, not a household member, so their print carries no
// people row (person_id NULL) and their own stable `person-...` id in subject_id instead.

/** Every live performer print of one face model, oldest first by nothing in particular - recall picks the best match itself. */
function livePerformerRows(modelId: string): PrintRow[] {
  return db
    .select()
    .from(biometricPrints)
    .where(and(eq(biometricPrints.subjectKind, "performer"), eq(biometricPrints.modelId, modelId), isNull(biometricPrints.deletedAt)))
    .all() as PrintRow[];
}

/** The adult who consented to remember this performer. Only an adult may work with a camera, so only an adult may enroll what a camera saw. */
export function rememberPerformerPrint(actor: PersonRow, input: PerformerPrintInput): OpResult<BiometricPrintSummary> {
  const gate = requireAdultActor(actor);
  if (!gate.ok) return { ok: false, status: 403, error: gate.error };
  if (isGuestRole(actor.role)) return { ok: false, status: 403, error: "A guest cannot save a performer. Ask someone who lives here." };
  const name = input.name.trim();
  if (!name) return { ok: false, status: 400, error: "A performer needs a name - the name the companion says when it recognizes them" };

  const known = KNOWN_MODELS[SFACE_MODEL_ID]!;
  const embedding = Array.from(input.embedding);
  if (embedding.length !== known.dim) return { ok: false, status: 400, error: `${SFACE_MODEL_ID} embeddings must have ${known.dim} dimensions` };

  const now = new Date().toISOString();
  const candidate: BiometricPrintT = {
    id: newBiometricPrintId(),
    person_id: newPersonId(),
    subject_kind: "performer",
    subject_name: name,
    modality: "face",
    model_id: SFACE_MODEL_ID,
    model_sha256: known.sha256,
    dim: known.dim,
    embedding,
    captured_by: null,
    consent_at: now,
    consented_by_person_id: actor.id,
    created_at: now,
    updated_at: now,
    deleted_at: null,
    hlc: nextHlc(),
  };
  const parsed = BiometricPrint.safeParse(candidate);
  if (!parsed.success) return { ok: false, status: 400, error: parsed.error.message };
  const problems = validateBiometricPrint(parsed.data);
  if (problems.length > 0) return { ok: false, status: 400, error: problems.join("; ") };

  // The same name replaces its older print: one performer, one live vector, so a renamed or re-shot headshot cannot leave two answers.
  const older = db.select({ id: biometricPrints.id }).from(biometricPrints)
    .where(and(eq(biometricPrints.subjectKind, "performer"), eq(biometricPrints.subjectName, name), isNull(biometricPrints.deletedAt)))
    .all();
  db.transaction((tx) => {
    for (const row of older) tombstonePrint(tx, row.id, now);
    insertPerformerPrint(tx, parsed.data, parsed.data.person_id);
  });

  const { embedding: _embedding, ...summary } = parsed.data;
  return { ok: true, status: 201, value: summary };
}

/** The best live performer print of the same model, by cosine similarity, at or above PERFORMER_THRESHOLD. Null when nobody qualifies. */
export function recallPerformerPrint(embedding: Float32Array): { name: string; similarity: number } | null {
  let best: { name: string; similarity: number } | null = null;
  for (const row of livePerformerRows(SFACE_MODEL_ID)) {
    if (!row.embeddingEncrypted || !row.subjectName) continue;
    const stored = JSON.parse(decryptSecret(row.embeddingEncrypted)) as number[];
    const similarity = faceCosine(embedding, Float32Array.from(stored));
    if (similarity >= PERFORMER_THRESHOLD && (best === null || similarity > best.similarity)) best = { name: row.subjectName, similarity };
  }
  return best;
}

/** Every live performer print, metadata only. Owner or admin only: this is the household's own cast list, not something a guest reads. */
export function listPerformerPrints(actor: PersonRow): OpResult<BiometricPrintSummary[]> {
  if (!isOwnerOrAdmin(actor)) return { ok: false, status: 403, error: "Only an owner or admin can see the remembered performers" };
  const rows = db.select().from(biometricPrints)
    .where(and(eq(biometricPrints.subjectKind, "performer"), isNull(biometricPrints.deletedAt)))
    .all() as PrintRow[];
  return { ok: true, status: 200, value: rows.map(toSummary) };
}

/** Forget one performer print: tombstoned, embedding scrubbed, so it is never recalled again. Owner or admin only. */
export function forgetPerformerPrint(actor: PersonRow, printId: string): OpResult<{ success: true }> {
  if (!isOwnerOrAdmin(actor)) return { ok: false, status: 403, error: "Only an owner or admin can forget a remembered performer" };
  const row = db.select().from(biometricPrints)
    .where(and(eq(biometricPrints.id, printId), eq(biometricPrints.subjectKind, "performer"), isNull(biometricPrints.deletedAt)))
    .get() as PrintRow | undefined;
  if (!row) return { ok: false, status: 404, error: "No such performer print" };
  tombstonePrint(db, printId, new Date().toISOString());
  return { ok: true, status: 200, value: { success: true } };
}
