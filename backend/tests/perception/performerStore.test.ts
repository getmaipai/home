// PERCEPT-28 part 2: the print table holds performers. A performer is a public figure recognised on a screen, not a household member, so their
// print carries no people row and never reaches a robot, since a robot knows
// nobody but the people who live here.
import { beforeEach, expect, test } from "bun:test";
import { db, sqlite } from "@/db";
import { biometricPrints, people } from "@/db/schema";
import { eq } from "drizzle-orm";
import { resetDb } from "../reset-db";
import { newPersonId } from "@/lib/id";
import { nextHlc } from "@/lib/hlc";
import { encryptSecret } from "@/lib/secrets";
import { decryptBiometricPrintEmbedding, listPerformerPrints, listPrintsForSync, listRobotKnownPersonIds, forgetPerformerPrint, recallPerformerPrint, rememberPerformerPrint } from "@/lib/biometricPrints";

const DIM = 128;
/** A unit-ish vector with one hot slot, so two different names never match each other by accident. */
const vec = (hot: number) => Float32Array.from({ length: DIM }, (_, i) => (i === hot ? 1 : 0));

function person(role: string, displayName: string) {
  return db
    .insert(people)
    .values({ id: newPersonId(), displayName, role, avatarSeed: displayName.toLowerCase(), source: "hub", createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), hlc: nextHlc() })
    .returning()
    .get();
}

beforeEach(() => resetDb());

test("the migration rebuilds the table with the subject columns and keeps the index", () => {
  const columns = (sqlite.query(`PRAGMA table_info(biometric_prints)`).all() as Array<{ name: string; notnull: number }>).map((row) => row.name);
  for (const name of ["person_id", "subject_kind", "subject_name", "subject_id"]) expect(columns).toContain(name);
  const indexes = (sqlite.query(`PRAGMA index_list(biometric_prints)`).all() as Array<{ name: string }>).map((row) => row.name);
  expect(indexes).toContain("biometric_prints_person_id_idx");
});

test("remember then recall names the performer at or above the threshold", () => {
  const sage = person("owner", "Sage");
  const saved = rememberPerformerPrint(sage, { name: "Nova Reed", embedding: vec(3) });
  expect(saved.ok).toBe(true);
  if (!saved.ok) return;
  expect(saved.value.subject_kind).toBe("performer");
  expect(saved.value.subject_name).toBe("Nova Reed");
  expect(saved.value.modality).toBe("face");
  expect(saved.value.consented_by_person_id).toBe(sage.id);

  const row = db.select().from(biometricPrints).where(eq(biometricPrints.id, saved.value.id)).get()!;
  expect(row.personId).toBeNull();
  expect(row.subjectKind).toBe("performer");
  expect(row.subjectName).toBe("Nova Reed");
  expect(row.subjectId).toMatch(/^person-[a-z0-9]{6,}$/);
  // The embedding is encrypted like every other print: what comes back out is the plaintext vector.
  expect(row.embeddingEncrypted).not.toContain(",0.5,");
  expect(decryptBiometricPrintEmbedding(saved.value.id)).toEqual(Array.from(vec(3)));

  const recalled = recallPerformerPrint(vec(3));
  expect(recalled).not.toBeNull();
  expect(recalled!.name).toBe("Nova Reed");
  expect(recalled!.similarity).toBeGreaterThanOrEqual(0.4);
  // An unrelated vector matches nothing.
  expect(recallPerformerPrint(vec(1))).toBeNull();
});

test("the same name replaces its older print", () => {
  const sage = person("owner", "Sage");
  const first = rememberPerformerPrint(sage, { name: "Nova Reed", embedding: vec(3) });
  expect(first.ok).toBe(true);
  const second = rememberPerformerPrint(sage, { name: "Nova Reed", embedding: vec(7) });
  expect(second.ok).toBe(true);
  if (!second.ok || !first.ok) return;
  const rows = db.select().from(biometricPrints).all();
  const live = rows.filter((row) => row.deletedAt === null);
  expect(live).toHaveLength(1);
  expect(live[0]!.id).toBe(second.value.id);
  expect(db.select().from(biometricPrints).where(eq(biometricPrints.id, first.value.id)).get()!.embeddingEncrypted).toBeNull();
});

test("a child is refused", () => {
  const child = person("child", "Bramble");
  const saved = rememberPerformerPrint(child, { name: "Nova Reed", embedding: vec(3) });
  expect(saved.ok).toBe(false);
  if (saved.ok) return;
  expect(saved.status).toBe(403);
  expect(db.select().from(biometricPrints).all()).toHaveLength(0);
});

test("listPrintsForSync and listRobotKnownPersonIds stay household-only", () => {
  const sage = person("owner", "Sage");
  rememberPerformerPrint(sage, { name: "Nova Reed", embedding: vec(3) });
  db.insert(biometricPrints)
    .values({
      id: "print-householdone",
      personId: sage.id,
      subjectKind: "household",
      modality: "face",
      modelId: "sface-2021dec",
      modelSha256: "a".repeat(64),
      dim: DIM,
      embeddingEncrypted: encryptSecret(JSON.stringify(Array.from(vec(1)))),
      consentAt: new Date().toISOString(),
      consentedByPersonId: sage.id,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      deletedAt: null,
      hlc: nextHlc(),
    })
    .run();

  const sync = listPrintsForSync();
  expect(sync.map((print) => print.subject_kind)).toEqual(["household"]);
  expect(sync.map((print) => print.person_id)).toEqual([sage.id]);
  expect(listRobotKnownPersonIds()).toEqual([sage.id]);
});

test("list and forget need owner or admin", () => {
  const owner = person("owner", "Sage");
  const guest = person("guest", "Clover");
  const saved = rememberPerformerPrint(owner, { name: "Nova Reed", embedding: vec(3) });
  expect(saved.ok).toBe(true);
  if (!saved.ok) return;

  const deniedList = listPerformerPrints(guest);
  expect(deniedList.ok).toBe(false);
  const deniedForget = forgetPerformerPrint(guest, saved.value.id);
  expect(deniedForget.ok).toBe(false);

  const listed = listPerformerPrints(owner);
  expect(listed.ok).toBe(true);
  if (!listed.ok) return;
  expect(listed.value.map((print) => print.subject_name)).toEqual(["Nova Reed"]);
});

test("a forgotten print is not recalled", () => {
  const owner = person("owner", "Sage");
  const saved = rememberPerformerPrint(owner, { name: "Nova Reed", embedding: vec(3) });
  expect(saved.ok).toBe(true);
  if (!saved.ok) return;
  expect(recallPerformerPrint(vec(3))?.name).toBe("Nova Reed");

  const forgotten = forgetPerformerPrint(owner, saved.value.id);
  expect(forgotten.ok).toBe(true);
  expect(recallPerformerPrint(vec(3))).toBeNull();
  const row = db.select().from(biometricPrints).where(eq(biometricPrints.id, saved.value.id)).get()!;
  expect(row.embeddingEncrypted).toBeNull();
  expect(row.deletedAt).not.toBeNull();
});
test("a guest cannot save a performer, even with adult controls", () => {
  const guest = person("guest", "Clover");
  const saved = rememberPerformerPrint({ ...guest, controls: "adult" } as typeof guest, { name: "Nova Reed", embedding: vec(3) });
  expect(saved.ok).toBe(false);
  expect(recallPerformerPrint(vec(3))).toBeNull();
});
