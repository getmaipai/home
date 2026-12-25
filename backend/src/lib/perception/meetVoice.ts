// PERCEPT-29 (rule I12): people met at home, wired onto the robot's voice path. One household switch decides whether anything is kept, and there
// is no consent step of any kind: a line that gives a name is stored on the spot, and "forget me" takes it back out. Storage is the database:
// each name becomes a guest profile with one encrypted voice print, built the way POST /api/people builds a person.
import { and, eq, isNull } from "drizzle-orm";
import { db } from "@/db";
import { biometricPrints, people } from "@/db/schema";
import { newPersonId } from "@/lib/id";
import { nextHlc } from "@/lib/hlc";
import { decryptSecret, encryptSecret } from "@/lib/secrets";
import { controlsForNewPerson, isGuestRole } from "@/lib/audience";
import { parsePersonCandidate, personToDbValues } from "@/lib/personShape";
import { decryptBiometricPrintEmbedding, enrollMetVoicePrint } from "@/lib/biometricPrints";
import { getHouseholdSettingValue } from "@/lib/settings";
import { nameVoice } from "@/lib/perception/robotVoiceName";
import { createMetAtHome, type MetEntry, type MetStore } from "@/lib/perception/metAtHome";
import { parseNaming } from "@/lib/perception/naming";
import type { PersonRow } from "@/types";

/** The voice model a met-at-home print claims, the same one household voice samples use. */
export const MET_VOICE_MODEL_ID = "nemo-titanet-small-v1";

/** The household switch. Off means nothing at all happens, so a home that never asked for this keeps none of it. */
export const LEARN_AT_HOME_KEY = "people.learn_at_home";

type PrintRow = typeof biometricPrints.$inferSelect;
type PersonTable = typeof people.$inferSelect;

/** Every live guest voice print of this model, with its person, that this companion met (PERCEPT-62: no other companion matches it). These are
 * the names Home holds about people met at home. */
function metRows(companion: string | null): Array<{ print: PrintRow; person: PersonTable }> {
  return db
    .select({ print: biometricPrints, person: people })
    .from(biometricPrints)
    .innerJoin(people, eq(biometricPrints.personId, people.id))
    .where(and(eq(people.role, "guest"), eq(biometricPrints.modality, "voice"), eq(biometricPrints.modelId, MET_VOICE_MODEL_ID), isNull(biometricPrints.deletedAt), isNull(people.deletedAt), companion === null ? isNull(biometricPrints.companionId) : eq(biometricPrints.companionId, companion)))
    .all();
}

/** The live voice print ids of one person, oldest first. */
function voicePrintIds(personId: string): string[] {
  return db
    .select({ id: biometricPrints.id })
    .from(biometricPrints)
    .where(and(eq(biometricPrints.personId, personId), eq(biometricPrints.modality, "voice"), isNull(biometricPrints.deletedAt)))
    .all()
    .map((row) => row.id);
}

/** A fresh guest profile carrying exactly this name, built the way POST /api/people builds one. Returns its id. */
export function createGuest(name: string): string {
  const now = new Date().toISOString();
  const id = newPersonId();
  const candidate = parsePersonCandidate({
    id,
    display_name: name,
    nickname: null,
    birthdate: null,
    role: "guest",
    avatar_seed: id,
    source: "hub",
    local_only: false,
    created_at: now,
    updated_at: now,
    deleted_at: null,
    hlc: nextHlc(),
    enabled: true,
    guest_expires_at: null,
    controls: controlsForNewPerson("guest", null),
    memorialized_at: null,
  });
  if (!candidate.success) throw new Error(`The guest profile for "${name}" is incomplete: ${candidate.error.issues.map((issue) => issue.message).join("; ")}`);
  db.insert(people).values(personToDbValues(candidate.data)).run();
  return id;
}

/** Tombstone every live voice print of one person and the person themself, so "forget me" leaves nothing behind. */
function forgetPerson(personId: string): void {
  const now = new Date().toISOString();
  for (const printId of voicePrintIds(personId)) {
    db.update(biometricPrints).set({ embeddingEncrypted: null, deletedAt: now, updatedAt: now, hlc: nextHlc() }).where(eq(biometricPrints.id, printId)).run();
  }
  // PERCEPT-50: a face named from this voice goes with it.
  db.update(biometricPrints).set({ embeddingEncrypted: null, deletedAt: now, updatedAt: now, hlc: nextHlc() })
    .where(and(eq(biometricPrints.personId, personId), eq(biometricPrints.subjectKind, "met_at_home"), eq(biometricPrints.modality, "face"), isNull(biometricPrints.deletedAt))).run();
  db.update(people).set({ deletedAt: now, updatedAt: now, nickname: null, birthdate: null, hlc: nextHlc() }).where(eq(people.id, personId)).run();
}

/** The first names and nicknames of everyone in the household who is not a guest, lower case. */
export function householdNames(): Set<string> {
  const rows = db.select({ name: people.displayName, nickname: people.nickname, role: people.role }).from(people).where(isNull(people.deletedAt)).all();
  return new Set(rows.filter((r) => !isGuestRole(r.role)).flatMap((r) => [r.name.split(/\s+/)[0] ?? "", r.nickname ?? ""]).map((n) => n.toLowerCase()).filter(Boolean));
}

/** The met-at-home store over the database: one guest profile per name, one encrypted voice print each. */
export function metVoiceStore(actor: PersonRow, companion: string | null): MetStore {
  return {
    put(entry: MetEntry): string {
      const vector = JSON.parse(decryptSecret(entry.embeddingEncrypted)) as number[];
      const held = db.select({ id: people.id }).from(people).where(and(eq(people.id, entry.id), isNull(people.deletedAt))).get();
      if (held) {
        db.update(people).set({ displayName: entry.name, updatedAt: new Date().toISOString(), hlc: nextHlc() }).where(eq(people.id, entry.id)).run();
        return entry.id;
      }
      const id = createGuest(entry.name);
      enrollMetVoicePrint(actor, id, vector, companion);
      return id;
    },
    all(): MetEntry[] {
      return metRows(companion).map(({ print, person }) => ({
        id: person.id,
        name: person.displayName,
        subjectKind: "met_at_home",
        embeddingEncrypted: encryptSecret(JSON.stringify(decryptBiometricPrintEmbedding(print.id) ?? [])),
        lastSeenAt: Date.parse(person.updatedAt),
      }));
    },
    remove(id: string): void {
      forgetPerson(id);
    },
  };
}

const GATES = { switchOn: true, cameraOn: true, quietHours: false, dontLearnToday: false };

/** What one heard line did: a name was learned, or somebody was forgotten. */
export interface MeetOutcome {
  kind: "learned" | "forgotten";
  name?: string;
}

/** Hear one line in the speaker's own voice. Null when the household switch is off, when the line reads as nothing, when nobody said "my name
 * is", or when the voice already belongs to an enrolled household person. */
export function hearForMeeting(input: { text: string; embedding: number[]; actor: PersonRow; companion: string | null }): MeetOutcome | null {
  if (getHouseholdSettingValue(LEARN_AT_HOME_KEY) !== true) return null;
  const parsed = parseNaming(input.text);
  if (!parsed) return null;
  const store = metVoiceStore(input.actor, input.companion);
  const met = createMetAtHome(store, () => Date.now());

  if (parsed.kind === "forget") {
    const matched = met.match(input.embedding);
    if (!matched) return null;
    store.remove(matched.id);
    return { kind: "forgotten" };
  }

  // Only a line that plainly says "my name is" counts: the clip is this speaker's own voice, so anything else is somebody else being named.
  if (!/\bmy name is\b/i.test(input.text)) return null;
  if (nameVoice(input.embedding) !== null) return null;
  // A household member who never turned voice matching on would otherwise be doubled as a guest under their own name.
  if (householdNames().has(parsed.name.toLowerCase())) return null;
  // Someone already met says their name again: keep the one record, under the name they just gave.
  const known = met.match(input.embedding);
  if (known) {
    met.rename(known.id, parsed.name);
    return { kind: "learned", name: parsed.name };
  }

  const id = met.introduce({ gates: GATES, source: "room", name: parsed.name, embedding: input.embedding, age: "adult" });
  if (id === null) return null;
  return { kind: "learned", name: parsed.name };
}
