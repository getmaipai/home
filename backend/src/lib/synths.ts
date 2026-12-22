import { Synth, type Synth as SynthShape } from "@maipai/spec/gen/ts/synth.js";
import type { PackageManifest } from "@maipai/spec/gen/ts/manifest.js";
import { and, eq, isNull, ne } from "drizzle-orm";
import { db } from "@/db";
import { people } from "@/db/schema";
import type { PersonRow } from "@/types";
import { listPackageIds, loadManifestOnly } from "@/lib/plugins";
import { getHouseholdCompanion, householdCompanionAuthorId, listHouseholdCompanionIds, createHouseholdCompanion, updateHouseholdCompanionSynth, createLink, isLinkId, readLink, listLinkIds, deleteHouseholdCompanion } from "@/lib/householdCompanions";
import { personaFromManifest, reloadPersonas, type Persona } from "@/lib/persona";
import { companionFloor, registerGuiseVisibility, registerSpeakerVisibility } from "@/lib/robotCompanion";
import { mayUseCompanion, pickRefusal } from "@/lib/companionsApp";
import { getPersonSettingValue, getSettingValueForPerson, setValue } from "@/lib/settings";
import { passFor } from "@/lib/filter/pass";
import { canManage } from "@/lib/personLifecycle";
import { speakerAgeBand, type AgeBand } from "@/lib/ageBand";
import { nextHlc } from "@/lib/hlc";
import { registerCastSynthGate } from "@/lib/mediaProductions";
import { canUseSubject, createMediaSubject, registerSynthFactDeriver, subjectRowById } from "@/lib/mediaSubjects";
import { mediaSubjects } from "@/db/schema";
import { readLook, versionPath } from "@/lib/companionLook";
import { readFileSync } from "node:fs";
import { storeFile } from "@/lib/attachments";
import { trackBackgroundWork } from "@/lib/backgroundWork";
import { NOT_AVAILABLE_HERE } from "@/lib/notAvailable";

export type SynthRecord = SynthShape;
type Companion = NonNullable<PackageManifest["companion"]>;
export type SynthWriteResult = { ok: true; value: { id: string; manifest: PackageManifest; companion: Companion; synth: SynthRecord; researching?: boolean } } | { ok: false; status?: 400 | 403 | 404; error: string };
const synthCache = new Map<string, { signature: string; value: SynthRecord }>();

function manifestOf(id: string): PackageManifest | null {
  const household = getHouseholdCompanion(id);
  if (household) return household;
  const loaded = loadManifestOnly(id);
  return loaded.ok && loaded.value.kind === "companion" && loaded.value.companion ? loaded.value : null;
}
function ownerId(): string | null { return db.select({ id: people.id }).from(people).where(and(eq(people.role, "owner"), isNull(people.deletedAt))).get()?.id ?? null; }
function synthFor(manifest: PackageManifest, id: string): SynthRecord | null {
  if (!manifest.companion) return null;
  const now = new Date().toISOString();
  const raw = manifest.synth ?? { based_on: { kind: "none" as const, person_id: null, name: null, refresh: "7d" as const, minor: false }, life: { enabled: true, seed: "" }, subject_id: null, pins: { dials: [], examples: [] }, phrase_sources: {}, forked_from: null, private_to: null, owner_person_id: ownerId() ?? "person-unknown", provenance: "catalog:companion", created_at: now, updated_at: now, hlc: nextHlc() };
  const result = { id, persona: manifest.companion, ...raw };
  const parsed = (awaitSynthSchema()).safeParse(result);
  return parsed.success ? parsed.data : null;
}
function awaitSynthSchema() { return Synth; }
/** A bundled (catalog) synth has no household record to hold `subject_id`, so its link lives in the subject row (`media_subjects.synth_id`) and is read back here: still one link, one place. */
function withBundledLink(synth: SynthRecord | null): SynthRecord | null {
  if (!synth || synth.subject_id || getHouseholdCompanion(synth.id)) return synth;
  const row = db.select({ id: mediaSubjects.id }).from(mediaSubjects).where(eq(mediaSubjects.synthId, synth.id)).get();
  return row ? { ...synth, subject_id: row.id } : synth;
}
export function synthById(id: string): SynthRecord | null {
  const manifest = manifestOf(id);
  if (!manifest) { synthCache.delete(id); return null; }
  const signature = JSON.stringify(manifest), cached = synthCache.get(id);
  if (cached?.signature === signature) return withBundledLink(cached.value);
  const value = synthFor(manifest, id);
  if (value) synthCache.set(id, { signature, value }); else synthCache.delete(id);
  return withBundledLink(value);
}
export function synthPersona(synth: SynthRecord): Persona | null {
  const manifest = manifestOf(synth.id);
  if (!manifest) return null;
  return personaFromManifest(synth.id, { ...manifest, companion: synth.persona }, true);
}
export function synthFloor(synth: SynthRecord): AgeBand { return companionFloor(synth.persona.audience ?? "adult"); }
function personById(id: string): PersonRow | null { return db.select().from(people).where(and(eq(people.id, id), isNull(people.deletedAt))).get() ?? null; }
export function ownerActor(synth: SynthRecord): PersonRow | null {
  const person = personById(synth.owner_person_id);
  if (person && person.enabled && !person.memorializedAt) return person;
  // A bundled synth records the household owner at the moment it was first read; when that was before the owner existed ("person-unknown") or the owner has since changed, the current household owner is its maker. A private fork never falls back.
  if (synth.private_to || synth.forked_from) return null;
  const owner = personById(ownerId() ?? "");
  return owner && owner.enabled && !owner.memorializedAt ? owner : null;
}

// THE one gate (architect, 2026-11-07): applies companion use, private fork oversight, and the two subject consent settings.
export function maySeeSynth(actor: PersonRow, synth: SynthRecord, now = new Date()): boolean {
  const persona = synthPersona(synth);
  if (!persona || !mayUseCompanion(actor, persona)) return false;
  if (synth.private_to && synth.private_to !== actor.id) {
    const privateOwner = personById(synth.private_to);
    if (!privateOwner || !canManage(actor, privateOwner) || speakerAgeBand(privateOwner, now) === "adult") return false;
  }
  if (synth.based_on.kind === "household_member" && synth.based_on.person_id) {
    if (getSettingValueForPerson(synth.based_on.person_id, "synths.of_me") === false) return false;
  }
  if (synth.based_on.kind === "real_person" && speakerAgeBand(actor, now) !== "adult") {
    // A child or teen reaches a real-person synth only at "all", or at "ask" once a parent's yes put the id in the lasting-yes list.
    const mode = passFor(actor.id).settings["synths.real_people"];
    if (mode === "all") return true;
    if (mode !== "ask") return false;
    const allowed = passFor(actor.id).settings["synths.real_people_allowed"];
    return Array.isArray(allowed) && allowed.includes(synth.id);
  }
  return true;
}
export function getSynth(actor: PersonRow, id: string): SynthRecord | null {
  const synth = synthById(id);
  return synth && maySeeSynth(actor, synth) ? synth : null;
}
export function listSynths(actor: PersonRow): SynthRecord[] {
  return [...new Set([...listPackageIds(), ...listHouseholdCompanionIds()])]
    .map((id) => synthById(id)).filter((synth): synth is SynthRecord => !!synth && maySeeSynth(actor, synth))
    .sort((a, b) => b.updated_at.localeCompare(a.updated_at));
}
function deniedUse(actor: PersonRow, synth: SynthRecord): string {
  const base = synthPersona(synth);
  return (base && pickRefusal(actor, base)) || NOT_AVAILABLE_HERE;
}
function stampSynth(id: string, persona: Companion, base: Partial<Synth>, owner: string, provenance: string): SynthRecord {
  const now = new Date().toISOString();
  return Synth.parse({ id, persona, based_on: base.based_on ?? { kind: "none", person_id: null, name: null, refresh: "7d", minor: false }, life: base.life ?? { enabled: true, seed: "" }, subject_id: base.subject_id ?? null, pins: base.pins ?? { dials: [], examples: [] }, phrase_sources: base.phrase_sources ?? {}, forked_from: base.forked_from ?? null, private_to: base.private_to ?? null, owner_person_id: owner, provenance, created_at: base.created_at ?? now, updated_at: now, hlc: nextHlc() });
}
function synthBlock(synth: SynthRecord): NonNullable<PackageManifest["synth"]> { const { id: _id, persona: _persona, ...block } = synth; return block; }
export async function createSynth(actor: PersonRow, input: { persona: Companion; based_on: Synth["based_on"]; life: Synth["life"] }): Promise<SynthWriteResult> {
  if (input.based_on.kind === "real_person" && speakerAgeBand(actor, new Date()) !== "adult") return { ok: false, status: 403, error: "Only an adult can base a synth on a real person." };
  if (input.based_on.kind === "household_member" && (!input.based_on.person_id || !personById(input.based_on.person_id))) return { ok: false, status: 400, error: "Pick a person from the household." };
  if (speakerAgeBand(actor, new Date()) !== "adult" && input.based_on.kind !== "none") return { ok: false, status: 403, error: "Only an adult can base a synth on a real person. Make an invented one instead." };
  if (input.based_on.kind === "real_person" && !input.based_on.name?.trim()) return { ok: false, status: 400, error: "A real-person synth needs a name. Enter the public figure's name and try again." };
  if (input.based_on.kind === "household_member" && !input.based_on.person_id) return { ok: false, status: 400, error: "A household-member synth needs a person. Choose a household member and try again." };
  if (input.based_on.kind === "household_member" && input.based_on.person_id) {
    const member = personById(input.based_on.person_id);
    if (member && getSettingValueForPerson(member.id, "synths.of_me") === false) return { ok: false, status: 403, error: `${member.displayName} has turned off synths of them.` };
  }
  const persona = { ...input.persona, status: input.persona.status ?? "ready", audience: input.based_on.kind === "real_person" ? input.persona.audience ?? "adult" : input.persona.audience };
  let synth: SynthRecord;
  try { synth = stampSynth("hc-pending", persona, { based_on: input.based_on, life: { ...input.life, enabled: input.based_on.kind === "none" && input.life.enabled }, private_to: null, forked_from: null }, actor.id, "home:synth"); }
  catch { return { ok: false, status: 400, error: "The synth details are incomplete or invalid. Fill in its name, speaking style and examples, then try again." }; }
  const made = createHouseholdCompanion(persona, { display_name: actor.displayName, person_id: actor.id }, persona.audience ?? "adult", { synth: synthBlock(synth), companion: { audience: persona.audience ?? "adult", status: persona.status ?? "ready" } });
  if (!made.ok || !made.value.companion) return { ok: false, status: 400, error: made.ok ? "The synth could not be saved. Check its fields and try again." : made.error };
  const saved = synthFor(made.value, made.value.id);
  reloadPersonas();
  if (saved?.life.enabled) {
    const { writeOrigin } = await import("@/lib/talent/life");
    await writeOrigin(saved, actor);
  }
  if (saved?.based_on.kind === "real_person") {
    trackBackgroundWork(import("@/lib/talent/researcher").then(({ startInitialResearch }) => startInitialResearch(saved, actor)).catch(() => undefined));
  }
  return saved ? { ok: true, value: { id: made.value.id, manifest: made.value, companion: made.value.companion, synth: saved, ...(saved.based_on.kind === "real_person" ? { researching: true } : {}) } } : { ok: false, status: 400, error: "The synth could not be saved. Check its fields and try again." };
}
export function updateSynth(actor: PersonRow, id: string, patch: Partial<Pick<SynthRecord, "persona" | "based_on" | "life" | "subject_id" | "pins" | "phrase_sources">>): SynthWriteResult {
  const current = synthById(id), manifest = manifestOf(id);
  if (!current || !manifest?.companion) return { ok: false, status: 404, error: "That synth could not be found. Check its ID and try again." };
  if (current.owner_person_id !== actor.id && actor.role !== "owner" && actor.role !== "admin") return { ok: false, status: 403, error: "Only the synth's maker or an admin can change it." };
  const next = stampSynth(id, patch.persona ?? current.persona, { ...current, ...patch, based_on: patch.based_on ?? current.based_on, life: patch.life ?? current.life }, current.owner_person_id, current.provenance);
  const result = updateHouseholdCompanionSynth(id, synthBlock(next), next.persona);
  return result.ok && result.value.companion ? { ok: true, value: { id, manifest: result.value, companion: result.value.companion, synth: next } } : { ok: false, status: 400, error: result.ok ? "The synth could not be saved. Check its fields and try again." : result.error };
}

/**
 * CREATOR-04: the two-link write. `synth.subject_id` is the source of truth; the subject's `synth_id` is written in the same transaction, so no reader
 * sees one without the other. The synth file is written last: when it fails the subject row rolls back with it. The actor must be able to edit the synth
 * and use the subject; a household member's subject is never linked (it is managed through the cast); a real subject is never linked to a fictional synth;
 * relinking clears the old subject's `synth_id`; `synth_id` is unique.
 */
export function linkSynthSubject(actor: PersonRow, synthId: string, subjectId: string): void {
  db.transaction(() => {
    const synth = synthById(synthId);
    if (!synth) throw new Error("That synth could not be found. Check its ID and try again.");
    if (synth.owner_person_id !== actor.id && actor.role !== "owner" && actor.role !== "admin") throw new Error("Only the synth's maker or an admin can link its subject.");
    const row = subjectRowById(subjectId);
    if (!row || !canUseSubject(actor, row)) throw new Error("That subject could not be found. Choose another and try again.");
    if (row.personId) throw new Error("A household member's subject is managed through the cast and cannot be linked to a synth.");
    if (row.synthId && row.synthId !== synthId) throw new Error("That subject already belongs to another synth. Choose a different subject.");
    if (row.real && synth.based_on.kind === "none") throw new Error("That subject is a real person and this synth is invented. Base the synth on that person, or choose another subject.");
    db.update(mediaSubjects).set({ synthId: null, updatedAt: new Date().toISOString(), hlc: nextHlc() }).where(and(eq(mediaSubjects.synthId, synthId), ne(mediaSubjects.id, subjectId))).run();
    db.update(mediaSubjects).set({ synthId, updatedAt: new Date().toISOString(), hlc: nextHlc() }).where(eq(mediaSubjects.id, subjectId)).run();
    if (!getHouseholdCompanion(synthId)) return; // a bundled synth: the subject row's synth_id written above is the link
    const saved = updateSynth(actor, synthId, { subject_id: subjectId });
    if (!saved.ok) throw new Error(`The synth's subject could not be saved. ${saved.error}`);
  });
}
/** Reuse the synth's one saved media subject across every production; made the first time the synth is cast anywhere. Everything runs in one synchronous
 *  transaction that re-checks first, so two calls (or a stale synth record) make one subject. `real` is derived from `based_on`, never stored by hand. */
export async function ensureSubject(synth: SynthRecord): Promise<string> {
  if (synthById(synth.id)?.subject_id) return synthById(synth.id)!.subject_id!;
  let subjectId = "";
  try {
    db.transaction(() => {
      const current = synthById(synth.id);
      if (!current) throw new Error("gone");
      if (current.subject_id) { subjectId = current.subject_id; return; }
      const actor = ownerActor(current);
      if (!actor) throw new Error("The synth's maker is unavailable. Choose another synth or restore its maker.");
      const existing = db.select().from(mediaSubjects).where(eq(mediaSubjects.synthId, current.id)).get();
      if (existing) { linkSynthSubject(actor, current.id, existing.id); subjectId = existing.id; return; }
      let referenceIds: string[] = [];
      const rest = readLook(current.id).rest;
      const path = rest ? versionPath(current.id, rest) : null;
      if (path) {
        try {
          const stored = storeFile(actor, { conversationId: null, turnId: null, mediaType: "image/png", bytes: new Uint8Array(readFileSync(path)), provenance: "media-subject-reference", name: `${current.persona.display_name}.png` });
          if (stored.ok) referenceIds = [stored.value.id];
        } catch { /* A missing portrait does not prevent a text-only subject. */ }
      }
      const subject = createMediaSubject(actor, { name: current.persona.display_name, kind: "character", look: current.persona.look_prompt ?? current.persona.display_name, referenceIds }, `talent:synth:${current.id}`);
      linkSynthSubject(actor, current.id, subject.id);
      subjectId = subject.id;
    });
  } catch (error) { throw new Error(error instanceof Error && error.message.startsWith("The synth's maker") ? error.message : "The synth's subject could not be saved. Try again."); }
  return subjectId;
}
registerSynthFactDeriver((id) => { const synth = synthById(id); return synth ? { real: synth.based_on.kind !== "none", minor: synth.based_on.minor === true, personId: synth.based_on.kind === "household_member" ? synth.based_on.person_id ?? null : null } : null; });
/**
 * LINK-01 (docs/design/linked-companions-2026-12-22.md): "Choose as my companion". Creates the person's one link to this synth, or returns the
 * one they already have, and points `persona.active_id` at it. Nothing is copied: the link follows the synth live except for the person's own
 * overrides, and its memories are its own.
 */
export function chooseSynth(actor: PersonRow, baseId: string): SynthWriteResult {
  const base = synthById(baseId);
  if (!base || isLinkId(baseId) || (base.private_to && base.private_to !== actor.id) || !maySeeSynth(actor, base)) return { ok: false, status: 404, error: base && !isLinkId(baseId) ? deniedUse(actor, base) : "That synth could not be found. Check its ID and try again." };
  if (base.persona.status && base.persona.status !== "ready") return { ok: false, status: 400, error: "That synth is not ready yet. Choose another, or ask its maker to finish it." };
  const made = createLink(actor.id, baseId);
  if (!made.ok) return { ok: false, status: 400, error: made.error };
  reloadPersonas();
  const manifest = getHouseholdCompanion(made.value.id), synth = synthById(made.value.id);
  if (!manifest?.companion || !synth) return { ok: false, status: 400, error: "The companion could not be read. Try again." };
  const picked = setValue(actor, `person:${actor.id}`, "persona.active_id", made.value.id);
  if (!picked.ok) return { ok: false, status: 400, error: `The companion was made, but could not be selected. ${picked.error} Choose it again from your companions.` };
  return { ok: true, value: { id: made.value.id, manifest, companion: manifest.companion, synth } };
}
/** Removes the person's own companion: its memories are tombstoned and `persona.active_id` goes back to the default when it pointed here. The synth is untouched. */
export function removeLink(actor: PersonRow, id: string): { ok: true } | { ok: false; status: 403 | 404; error: string } {
  const link = readLink(id);
  if (!link) return { ok: false, status: 404, error: "That companion could not be found." };
  const owner = personById(link.person_id);
  if (link.person_id !== actor.id && !(owner && canManage(actor, owner) && speakerAgeBand(owner, new Date()) !== "adult")) return { ok: false, status: 403, error: "Only the companion's owner can remove it." };
  if (owner && getPersonSettingValue(owner, "persona.active_id") === id) setValue(actor, `person:${owner.id}`, "persona.active_id", "default");
  if (!deleteHouseholdCompanion(id)) return { ok: false, status: 404, error: "The companion could not be removed. Check the household data folder and try again." };
  synthCache.delete(id); reloadPersonas();
  return { ok: true };
}
export function shareFork(actor: PersonRow, id: string): SynthWriteResult {
  const current = synthById(id), manifest = manifestOf(id);
  if (!current || !manifest?.companion) return { ok: false, status: 404, error: "That synth could not be found. Check its ID and try again." };
  if (!maySeeSynth(actor, current)) return { ok: false, status: 404, error: "That synth could not be found. Check its ID and try again." };
  if (isLinkId(id)) return { ok: false, status: 400, error: "A companion is your own view of a synth and cannot be shared. Make a new synth to share a character." };
  if (!current.forked_from) return { ok: false, status: 400, error: "Only a private fork can be shared." };
  const target = personById(current.owner_person_id);
  if (actor.id !== current.owner_person_id && !(target && canManage(actor, target) && speakerAgeBand(target, new Date()) !== "adult")) return { ok: false, status: 403, error: "Only the fork's owner or a manager of its minor owner can share it." };
  const next = stampSynth(id, current.persona, { ...current, private_to: null }, current.owner_person_id, current.provenance);
  const result = updateHouseholdCompanionSynth(id, synthBlock(next));
  return result.ok && result.value.companion ? { ok: true, value: { id, manifest: result.value, companion: result.value.companion, synth: next } } : { ok: false, status: 400, error: result.ok ? "The synth could not be saved. Check its fields and try again." : result.error };
}
/** LINK-01: a synth someone currently has as their companion (through a link) keeps living, like a fork did. */
export function isChosenSynth(id: string): boolean {
  return listLinkIds().some((linkId) => { const link = readLink(linkId); if (!link || link.synth_id !== id) return false; const person = personById(link.person_id); return !!person && getPersonSettingValue(person, "persona.active_id") === linkId; });
}
export function isCompanionFork(id: string): boolean {
  const synth = synthById(id);
  if (!synth?.forked_from) return false;
  return db.select().from(people).where(isNull(people.deletedAt)).all().some((person) => getPersonSettingValue(person, "persona.active_id") === id);
}

// A production may cast a synth's subject when the actor may use the synth (TALENT-02; mediaProductions.ts never imports this module).
registerCastSynthGate((actor, synthId, subjectId) => { const synth = synthById(synthId); return !!synth && maySeeSynth(actor, synth) && synth.subject_id === subjectId; });

// A robot may take only a synth that is visible to the speaker and not private to one person (IMPRESSION-01).
registerSpeakerVisibility((actor, id) => { const synth = synthById(id); return !!synth && maySeeSynth(actor, synth); });
registerGuiseVisibility((actor, synthId) => { const synth = synthById(synthId); return !!synth && synth.private_to === null && maySeeSynth(actor, synth); });
