// COMPANIONS-APP-01 (docs/design/companions-app-2026-10-21.md): what the Companions app shows about each companion, and who may see
// or pick it. The catalog is `PERSONAS` plus each companion package's manifest; nothing here is stored. The age rule is the robot
// rule's own (`companionFits`): a child sees child companions, a teen child and teen, an adult all.
import { and, eq, isNull, ne } from "drizzle-orm";
import { db } from "@/db";
import { conversations, people } from "@/db/schema";
import { speakerAgeBand, type AgeBand } from "@/lib/ageBand";
import { listDevicesByKind } from "@/lib/devices";
import { loadManifestOnly } from "@/lib/plugins";
import { PERSONAS, personaFromManifest, resolvePersona, type Persona } from "@/lib/persona";
import { companionFits, robotCompanionOf, robotControlsOf, ROBOT_GUISE_KEY } from "@/lib/robotCompanion";
import { companionsAllowed } from "@/lib/companions";
import { getHouseholdSettingValue, getPersonSettingValue } from "@/lib/settings";
import { companionVoiceKey } from "@/settings/companionVoiceKeys";
import { companionSettingKey } from "@maipai/spec/voice/ts/speechSounds.js";
import { voiceForSpeech, voiceSpeaks } from "@/lib/voiceForSpeech";
import { isBundledSynthId, getHouseholdCompanion, householdCompanionAuthorId, listHouseholdCompanionIds, listLinksFor, readLink } from "@/lib/householdCompanions";
import type { PersonRow } from "@/types";
import { readLook } from "@/lib/companionLook";
import { getDeviceSettingValue } from "@/lib/settings";
import { registerNotificationCompanionResolver, registerNotificationSenderResolver } from "@/lib/notificationCompanion";
import { LIVE_PERSONA_IDS } from "@/lib/personaIds";
import { registerTaskCompanionCheck } from "@/lib/taskCompanion";

const FORMALITY: Record<Persona["formality"], string> = {
  casual: "Talks like a friend.",
  neutral: "Plain and polite.",
  formal: "Careful and proper.",
};
const COMPLEXITY: Record<Persona["complexity"], string> = {
  simple: "Short, simple words.",
  standard: "Everyday words.",
  advanced: "Rich, detailed words.",
};
const ENGAGEMENT: Record<Persona["engagement"], string> = {
  brief: "Keeps it short and moves on.",
  balanced: "Asks a follow-up now and then.",
  curious: "Asks you things back and wants to know more.",
};
const FILLER: Record<Persona["filler_density"], string> = {
  none: "No filler words.",
  light: "A few casual words, like \"honestly\".",
  frequent: "Lots of casual chatter.",
};

// DYNAMIC-COMPANION-01: an "all" companion adapts to whoever it speaks to; only a teen or adult companion is a type of its own.
const TYPE_LABEL: Record<Persona["audience"], string> = { all: "Companion for everyone", teen: "Teen companion", adult: "Adult companion" };
const WHO_CAN_USE: Record<AgeBand, string> = {
  child: "Anyone in the family, including kids. It adapts to their role.",
  teen: "Teens and adults.",
  adult: "Adults only.",
};

export interface Dial { label: string; value: string }
export interface CompanionCard {
  id: string;
  name: string;
  type: AgeBand;
  type_label: string;
  tagline: string;
  who_can_use: string;
  dials: Dial[];
  voice: string;
  is_default: boolean;
  is_household: boolean;
  portrait: string | null;
  status: string;
  chats: number;
}
export interface CompanionDetail extends CompanionCard {
  about: string;
  pronouns: string | null;
  interests: string[];
  examples: string[];
  /** The voice setting the page plays and shows: the companion's own voice, else the one this person hears. */
  voice_value: string;
  voice_is_own: boolean;
  /** Admins only: the household voice setting for this companion ("default" when none). */
  voice_setting: string | null;
  language: CompanionLanguageSetting | null;
  /** SPEECH-STYLE-03: the household's speech rate for this companion, with the spec's own copy for each option. Admin adults only; null for everyone else (a minor sees nothing). */
  speech_rate: { key: string; value: string; label: string; options: Array<{ value: string; label: string; text: string }> } | null;
  /** Admins only: the people and robots using this companion. */
  used_by: { people: Array<{ id: string; name: string }>; robots: Array<{ id: string; name: string }> } | null;
}

function dialsOf(persona: Persona): Dial[] {
  return [
    { label: "How it talks", value: FORMALITY[persona.formality] },
    { label: "Word choice", value: COMPLEXITY[persona.complexity] },
    { label: "Questions back", value: ENGAGEMENT[persona.engagement] },
    { label: "Casual chatter", value: FILLER[persona.filler_density] },
  ];
}

function manifestOf(id: string) {
  const household = getHouseholdCompanion(id);
  if (household) return household; // a shipped synth's household copy wins over its package
  const loaded = loadManifestOnly(id);
  return loaded.ok && loaded.value.kind === "companion" ? loaded.value : null;
}

/** The person's chosen companion id. A choice the person's type no longer allows reads as the plain default, like the turn does. */
export function currentCompanionId(person: PersonRow): string {
  const band = speakerAgeBand(person, new Date());
  const picked = resolvePersona(getPersonSettingValue(person, "persona.active_id"));
  return companionFits(band, picked.floor) ? picked.id : "default";
}

export function registerCompanionNotificationResolver(): void {
  registerNotificationCompanionResolver((person) => {
    const persona = resolvePersona(currentCompanionId(person));
    return { id: persona.id, display_name: persona.display_name };
  });
  registerTaskCompanionCheck((person, companionId) => {
    const persona = resolvePersona(companionId);
    return persona.id === companionId && mayUseCompanion(person, persona);
  });
  registerNotificationSenderResolver((companionId) => {
    if (!LIVE_PERSONA_IDS.has(companionId)) return null;
    const persona = resolvePersona(companionId);
    return persona.id === companionId ? { id: persona.id, display_name: persona.display_name } : null;
  });
}

/** Whether this person may see and pick this companion. */
export function mayUseCompanion(person: PersonRow, persona: Persona): boolean {
  return companionAreaOn(person) && companionFits(speakerAgeBand(person, new Date()), persona.floor);
}

/** The household switch that turns companions off for a person (`companions.allowed`). */
export function companionAreaOn(person: PersonRow): boolean {
  return companionsAllowed(person.id);
}

/** Whether this signed-in person may create a household companion draft. */
export function canCreateCompanion(person: PersonRow, admin = false): boolean {
  const band = speakerAgeBand(person, new Date());
  return admin || band === "adult" || band === "teen";
}

function voiceLabel(value: string, own: boolean): string {
  if (own) return `Its own voice (${value})`;
  return "The voice you chose in Settings";
}

/** A synth is anyone's; a link only its own person's. */
function ownLinkOrSynth(person: PersonRow, id: string): boolean { const link = readLink(id); return !link || link.person_id === person.id; }

export function cardOf(person: PersonRow, persona: Persona): CompanionCard {
  const manifest = manifestOf(persona.id);
  const household = Boolean(getHouseholdCompanion(persona.id));
  const look = household ? readLook(persona.id) : null;
  const portrait = look?.rest && look.versions.some((version) => version.id === look.rest) ? `${persona.id}/${look.rest}` : null;
  const own = Boolean(manifest?.companion?.voice_id);
  const isDefault = currentCompanionId(person) === persona.id;
  const ownChats = db.select().from(conversations).where(and(eq(conversations.personId, person.id), ne(conversations.status, "deleted"))).all();
  const chats = ownChats.filter((conversation) => conversation.companionId === persona.id || (isDefault && conversation.companionId === null)).length;
  return {
    id: persona.id,
    name: persona.display_name,
    type: persona.floor,
    type_label: TYPE_LABEL[persona.audience],
    tagline: manifest?.companion?.tagline ?? manifest?.description ?? "",
    who_can_use: WHO_CAN_USE[persona.floor],
    dials: dialsOf(persona),
    voice: voiceLabel(manifest?.companion?.voice_id ?? "", own),
    is_default: isDefault,
    chats,
    is_household: household,
    portrait,
    status: manifest?.companion?.status ?? "ready",
  };
}

export function listCompanionCards(person: PersonRow, admin = false): CompanionCard[] {
  if (!companionAreaOn(person)) return [];
  // LINK-01: a link is its person's own; nobody else's companions are listed (rule 6a), and the person's own always are.
  const usable = PERSONAS.filter((persona) => mayUseCompanion(person, persona) && ownLinkOrSynth(person, persona.id));
  const stored = getPersonSettingValue(person, "companions.enabled");
  const held = Array.isArray(stored) && stored.every((id) => typeof id === "string") ? new Set(stored) : new Set(usable.map((persona) => persona.id));
  const defaultId = currentCompanionId(person);
  held.add(defaultId);
  held.add("default");
  for (const link of listLinksFor(person.id)) held.add(link.id);
  for (const id of listHouseholdCompanionIds()) {
    const household = getHouseholdCompanion(id);
    if (household?.companion && !isBundledSynthId(id) && householdCompanionAuthorId(id) === person.id) held.add(id);
  }
  const cards = usable.filter((persona) => held.has(persona.id)).map((persona) => cardOf(person, persona));
  const seen = new Set(cards.map((card) => card.id));
  if (admin || speakerAgeBand(person, new Date()) === "adult") {
    for (const id of listHouseholdCompanionIds()) {
      if (seen.has(id)) continue;
      const manifest = getHouseholdCompanion(id);
      if (!manifest?.companion || manifest.companion.status !== "draft" || seen.has(id)) continue;
      if (!admin && householdCompanionAuthorId(id) !== person.id) continue;
      const c = manifest.companion;
      cards.push({ id, name: c.display_name, type: "adult", type_label: TYPE_LABEL.adult, tagline: c.tagline ?? "", who_can_use: WHO_CAN_USE.adult,
        dials: [{ label: "How it talks", value: FORMALITY[c.formality] }, { label: "Word choice", value: COMPLEXITY[c.complexity] }, { label: "Questions back", value: ENGAGEMENT[c.engagement] }, { label: "Casual chatter", value: FILLER[c.filler_density] }],
        voice: voiceLabel(c.voice_id ?? "", Boolean(c.voice_id)), is_default: false, is_household: true, portrait: null, status: "draft", chats: 0 });
    }
  }
  return cards;
}

/** Companion ids this person currently holds, materializing the legacy unset state as all usable ids. */
export function heldCompanionIds(person: PersonRow): string[] {
  return listCompanionCards(person).map((card) => card.id);
}

/** Companion cards available to add, excluding the person's held set. */
export function discoverCompanionCards(person: PersonRow): CompanionCard[] {
  if (speakerAgeBand(person, new Date()) === "child" || !companionAreaOn(person)) return [];
  const held = new Set(heldCompanionIds(person));
  const cards = PERSONAS.filter((persona) => mayUseCompanion(person, persona) && ownLinkOrSynth(person, persona.id) && !held.has(persona.id)).map((persona) => cardOf(person, persona));
  for (const id of listHouseholdCompanionIds()) {
    if (held.has(id)) continue;
    const manifest = getHouseholdCompanion(id)?.companion;
    if (!manifest || manifest.status !== "ready") continue;
    const persona = PERSONAS.find((candidate) => candidate.id === id);
    if (!persona || !mayUseCompanion(person, persona)) continue;
    cards.push(cardOf(person, persona));
  }
  return cards;
}

/** A draft household companion this person may open: its author, or an admin. Drafts stay out of PERSONAS, so the profile builds one on the spot. */
export function draftPersonaFor(person: PersonRow, id: string, admin: boolean): Persona | null {
  if (!companionAreaOn(person) || !(admin || householdCompanionAuthorId(id) === person.id)) return null;
  const manifest = getHouseholdCompanion(id);
  return manifest?.companion?.status === "draft" ? personaFromManifest(id, manifest, true) : null;
}

export function companionDetail(person: PersonRow, persona: Persona, admin: boolean): CompanionDetail {
  const manifest = manifestOf(persona.id);
  const spec = manifest?.companion;
  const chosen = getHouseholdSettingValue(companionVoiceKey(persona.id));
  const householdVoice = typeof chosen === "string" && chosen && chosen !== "default" ? chosen : null;
  const ownVoice = householdVoice ?? spec?.voice_id ?? undefined;
  const voiceValue = voiceForSpeech({ actor: person, ...(ownVoice ? { companionVoice: ownVoice } : {}) });
  return {
    ...cardOf(person, persona),
    // A default is stored as the person's own link (PEOPLE-LINK-01); the synth it was made from is the default too, as far as its own page goes.
    is_default: currentCompanionId(person) === persona.id || readLink(currentCompanionId(person))?.synth_id === persona.id,
    about: spec?.backstory ?? manifest?.description ?? "",
    pronouns: spec?.pronouns ?? null,
    interests: [...(spec?.interests ?? [])],
    examples: [...(persona.examples ?? [])],
    voice_value: voiceValue,
    voice_is_own: Boolean(ownVoice),
    voice_setting: admin ? householdVoice ?? "default" : null,
    language: speakerAgeBand(person, new Date()) === "adult" ? languageOf(person, persona, ownVoice) : null,
    speech_rate: admin && speakerAgeBand(person, new Date()) === "adult" ? speechRateOf(persona) : null,
    used_by: admin ? usersOf(persona.id) : null,
  };
}

export type CompanionLanguageSetting = { scope: string; key: string; value: string; label: string; options: Array<{ value: string; label: string; text: string; voiced: boolean }> };

/** PREP-24: this person's own reply language for this companion, with which choices its voice can also speak. */
function languageOf(person: PersonRow, persona: Persona, ownVoice: string | undefined): CompanionLanguageSetting {
  const def = companionSettingKey("companion.language", persona.id, persona.display_name);
  const chosen = getPersonSettingValue(person, def.key);
  const options = def.range?.options ?? [];
  return {
    scope: `person:${person.id}`, key: def.key, value: typeof chosen === "string" && options.includes(chosen) ? chosen : "auto", label: def.label,
    options: options.map((value) => ({ value, label: def.copy?.option_labels?.[value] ?? value, text: def.copy?.options?.[value] ?? "", voiced: value === "auto" || voiceSpeaks(person, ownVoice, value) })),
  };
}

function speechRateOf(persona: Persona): NonNullable<CompanionDetail["speech_rate"]> {
  const def = companionSettingKey("companion.speech_rate", persona.id, persona.display_name);
  const chosen = getHouseholdSettingValue(def.key);
  const options = def.range?.options ?? [];
  return { key: def.key, value: typeof chosen === "string" && options.includes(chosen) ? chosen : "default", label: def.label, options: options.map((value) => ({ value, label: def.copy?.option_labels?.[value] ?? value, text: def.copy?.options?.[value] ?? "" })) };
}

function usersOf(companionId: string): NonNullable<CompanionDetail["used_by"]> {
  const rows = db.select().from(people).where(isNull(people.deletedAt)).all() as PersonRow[];
  const named = rows.filter((row) => { const current = currentCompanionId(row); return current === companionId || readLink(current)?.synth_id === companionId; }).map((row) => ({ id: row.id, name: row.displayName }));
  const robots = listDevicesByKind("robot").filter((device) => robotCompanionOf(device.id)?.id === companionId || getDeviceSettingValue(device.id, ROBOT_GUISE_KEY) === companionId).map((device) => ({ id: device.id, name: device.name }));
  return { people: named, robots };
}

/** Admins only: each robot, its controls and its companion, for the page's Robots panel. */
export function robotAssignments(): Array<{ id: string; name: string; controls: AgeBand; companion_id: string; companion_name: string | null; guise: string | null }> {
  return listDevicesByKind("robot").map((device) => {
    const companion = robotCompanionOf(device.id);
    const guiseId = getDeviceSettingValue(device.id, ROBOT_GUISE_KEY);
    const loaded = typeof guiseId === "string" && guiseId ? loadManifestOnly(guiseId) : null;
    const guise = typeof guiseId === "string" && guiseId ? (getHouseholdCompanion(guiseId)?.companion?.display_name ?? (loaded?.ok ? loaded.value.companion?.display_name ?? null : null)) : null;
    return { id: device.id, name: device.name, controls: robotControlsOf(device.id), companion_id: companion?.id ?? "", companion_name: companion?.name ?? null, guise };
  });
}

/** A plain refusal when this person may not pick this companion, else null. */
export function pickRefusal(person: PersonRow, persona: Persona): string | null {
  if (!companionAreaOn(person)) return "Companions are turned off for you. Ask an owner or admin to turn them on.";
  if (!companionFits(speakerAgeBand(person, new Date()), persona.floor)) {
    return `${persona.display_name} is a ${persona.audience} companion and is not one you can pick. Choose one from your list.`;
  }
  return null;
}

/** The settings writer's check for `persona.active_id`: the companion must fit the type of the person whose setting it is, whoever writes
 * it. A plain refusal, or null. */
export function personaWriteRefusal(scope: string, value: unknown): string | null {
  const match = /^person:([a-z0-9-]+)$/.exec(scope);
  if (!match || typeof value !== "string") return null;
  const persona = PERSONAS.find((candidate) => candidate.id === value);
  const target = db.select().from(people).where(eq(people.id, match[1]!)).get() as PersonRow | undefined;
  if (!persona || !target) return null;
  const link = readLink(value);
  if (link && link.person_id !== target.id) return "That companion belongs to someone else. Choose one from your list.";
  return companionFits(speakerAgeBand(target, new Date()), persona.floor) ? null : pickRefusal(target, persona);
}
