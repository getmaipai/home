import { cpSync, existsSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { PackageManifest, type PackageManifest as Manifest } from "@maipai/spec/gen/ts/manifest.js";
import { dataDir } from "@/lib/paths";
import { listPackageIds, loadManifestOnly } from "@/lib/plugins";
import { deleteLook } from "@/lib/companionLook";
import type { Synth } from "@maipai/spec/gen/ts/synth.js";
import { nextHlc } from "@/lib/hlc";
import { checkSpeechStyle } from "@maipai/spec/voice/ts/speechSounds.js";
import { floorProblemsForStyle } from "@/lib/speechSounds";
import { sqlite } from "@/db";
import { tombstoneMemoryRecords } from "@/lib/memory";
import { makeDir } from "@/lib/classFolders";
import { listPersonalityVersions, PERSONALITY_VERSION_KEYS, recordPersonalityVersion, type PersonalityVersion } from "@/lib/companionVersions";
import { CompanionLink, type CompanionLink as LinkRecord } from "@maipai/spec/gen/ts/companion-link.js";

function root(): string { return join(process.env.MAIPAI_DATA_DIR || dataDir, "companions"); }
type Companion = NonNullable<Manifest["companion"]>;
export type CompanionAuthor = { display_name: string; person_id?: string };
export type CompanionCopyOptions = { keepAudience?: boolean; keepStatus?: boolean; copyLook?: boolean; synth?: Partial<Synth> };
const ID_PATTERN = /^hc-[a-z0-9]+(?:-[a-z0-9]+)*$/;
/** spec/schemas/synth.schema.json owner_person_id (the shape lib/id.ts makes). */
const SPEC_PERSON_ID = /^person-[a-z0-9]{6,}$/;
/** The ids of the companion packages Home ships (Buddy, MaiPai, Nova, ...). They are ordinary synths now (docs/design/bundled-synths-and-bots-2026-12-22.md): each keeps its package id as its synth id, so every key that names it stays valid. */
let bundledIdCache: ReadonlySet<string> | null = null;
export function bundledSynthIds(): ReadonlySet<string> {
  if (!bundledIdCache) bundledIdCache = new Set([...listPackageIds()].sort().filter((id) => { const loaded = loadManifestOnly(id); return loaded.ok && loaded.value.kind === "companion" && !!loaded.value.companion; }));
  return bundledIdCache;
}
export function isBundledSynthId(id: string): boolean { return bundledSynthIds().has(id); }
function validId(id: string): boolean { return (ID_PATTERN.test(id) && id.length <= 40) || isBundledSynthId(id); }
function folder(id: string): string | null { return validId(id) ? join(root(), id) : null; }
/** The on-disk directory for a valid household synth or link (a shipped synth has one once the boot has seeded it). */
export function householdCompanionFolder(id: string): string | null { return folder(id); }
/** A real synth's own manifest.json; never a link. */
function readReal(id: string): Manifest | null {
  const dir = folder(id); if (!dir) return null;
  try {
    const value = PackageManifest.safeParse(JSON.parse(readFileSync(join(dir, "manifest.json"), "utf8")));
    return value.success && value.data.kind === "companion" && value.data.id === id ? value.data : null;
  } catch { return null; }
}
// LINK-01 (docs/design/linked-companions-2026-12-22.md): a person's companion is a link to one synth, stored as companions/<id>/link.json.
// `read` returns the resolved manifest for a link, so every reader that takes a companion id works unchanged.
const PERSONA_OVERRIDE_KEYS = ["display_name", "pronouns", "tagline", "backstory", "interests", "formality", "complexity", "engagement", "filler_density", "clock_style", "hedging", "social", "speech_flavor", "behavior", "examples", "examples_child", "examples_teen", "examples_adult", "look_prompt"] as const;
export type { LinkRecord };
function linkPath(id: string): string | null { const dir = folder(id); return dir ? join(dir, "link.json") : null; }
export function readLink(id: string): LinkRecord | null {
  const path = linkPath(id); if (!path || !existsSync(path)) return null;
  try { const value = CompanionLink.safeParse(JSON.parse(readFileSync(path, "utf8"))); return value.success && value.data.id === id ? value.data : null; } catch { return null; }
}
export function isLinkId(id: string): boolean { return readLink(id) !== null; }
/** The base of a link: a bundled companion, or a household synth that is not itself a link. */
function baseManifest(synthId: string): Manifest | null {
  const real = readReal(synthId); // a shipped synth's household copy wins over its package
  if (real?.companion) return real;
  const loaded = loadManifestOnly(synthId);
  return loaded.ok && loaded.value.kind === "companion" && loaded.value.companion ? loaded.value : null;
}
function emptySynthBlock(now: string): NonNullable<Manifest["synth"]> {
  return { based_on: { kind: "none", person_id: null, name: null, refresh: "7d", minor: false }, life: { enabled: true, seed: "" }, subject_id: null, pins: { dials: [], examples: [] }, phrase_sources: {}, forked_from: null, private_to: null, owner_person_id: "person-unknown", provenance: "home:synth", created_at: now, updated_at: now, hlc: nextHlc() } as NonNullable<Manifest["synth"]>;
}
/** The synth with the link's overrides laid over its companion block. Audience, status and animation come from the synth only. */
function resolveLink(link: LinkRecord): Manifest | null {
  const base = baseManifest(link.synth_id); if (!base?.companion) return null;
  const o = link.overrides ?? {};
  const companion = { ...base.companion, ...(o.persona ?? {}), ...(o.voice?.voice_id ? { voice_id: o.voice.voice_id } : {}), ...(o.speech?.speech_style ? { speech_style: o.speech.speech_style } : {}) } as Companion;
  const synth = { ...(base.synth ?? emptySynthBlock(link.created_at)), forked_from: link.synth_id, private_to: link.person_id, owner_person_id: link.person_id, subject_id: null, provenance: link.provenance, created_at: link.created_at, updated_at: link.updated_at, hlc: link.hlc } as NonNullable<Manifest["synth"]>;
  return { ...base, id: link.id, display: companion.display_name, companion, synth } as Manifest;
}
function read(id: string): Manifest | null {
  const link = readLink(id);
  return link ? resolveLink(link) : readReal(id);
}
/** The synth a link is based on, or null for a real synth. */
export function linkBaseId(id: string): string | null { return readLink(id)?.synth_id ?? null; }
function sameJson(a: unknown, b: unknown): boolean { return JSON.stringify(a ?? null) === JSON.stringify(b ?? null); }
/** The sparse overrides that turn the synth's companion block into `companion` (voice, speech and look flag kept from the link). */
function overridesFor(base: Companion, companion: Companion, keepLook: boolean): LinkRecord["overrides"] {
  const persona: Record<string, unknown> = {};
  for (const key of PERSONA_OVERRIDE_KEYS) if (!sameJson(base[key], companion[key]) && companion[key] !== undefined) persona[key] = companion[key];
  const overrides: LinkRecord["overrides"] = {};
  if (Object.keys(persona).length) overrides.persona = persona as never;
  if (companion.voice_id && companion.voice_id !== base.voice_id) overrides.voice = { voice_id: companion.voice_id };
  if (companion.speech_style && !sameJson(companion.speech_style, base.speech_style)) overrides.speech = { speech_style: companion.speech_style as never };
  if (keepLook) overrides.look = { own: true };
  return overrides;
}
function saveLink(link: LinkRecord): { ok: true } | { ok: false; error: string } {
  const dir = folder(link.id), parsed = CompanionLink.safeParse(link);
  if (!dir || !parsed.success) return { ok: false, error: "The companion link is not valid. Check it and try again." };
  try {
    makeDir(dir, { recursive: true });
    const tmp = join(dir, `.link-${crypto.randomUUID()}.tmp`);
    writeFileSync(tmp, `${JSON.stringify(parsed.data, null, 2)}\n`, { flag: "wx" });
    renameSync(tmp, join(dir, "link.json"));
    return { ok: true };
  } catch { return { ok: false, error: "The companion could not be saved. Check the household data folder and try again." }; }
}
const fieldLabels: Record<string, string> = {
  display_name: "Name", pronouns: "Pronouns", tagline: "One-line description", backstory: "About", interests: "Interests",
  behavior: "Behavior lines", examples: "Example lines", examples_child: "Child example lines", examples_teen: "Teen example lines",
  examples_adult: "Adult example lines", voice_id: "Voice", look_prompt: "Look prompt", formality: "Formality",
  complexity: "Word choice", engagement: "Questions back", filler_density: "Casual chatter",
  clock_style: "How it says the time", hedging: "How sure it sounds", social: "Humor, warmth and initiative",
};
type WriteResult = { ok: true; value: Manifest } | { ok: false; error: string; fields?: Record<string, string> };
function validationMessage(issue: { code: string; path: PropertyKey[]; minimum?: number | bigint; maximum?: number | bigint; origin?: string; message: string }, manifest: Manifest): { field: string; message: string } | null {
  const field = String(issue.path[issue.path.indexOf("companion") + 1] ?? "");
  const label = fieldLabels[field];
  if (!label) return null;
  const value = manifest.companion?.[field as keyof Companion];
  const tooSmall = issue.code === "too_small";
  const tooBig = issue.code === "too_big";
  const max = typeof issue.maximum === "bigint" ? Number(issue.maximum) : issue.maximum;
  const min = typeof issue.minimum === "bigint" ? Number(issue.minimum) : issue.minimum;
  const itemIndex = issue.path[issue.path.indexOf("companion") + 2];
  let message = `${label} is not valid. Check it and try again.`;
  if (tooSmall && typeof itemIndex === "number" && Array.isArray(value)) message = `${label} can't be empty. Add a few words.`;
  else if (tooBig && typeof itemIndex === "number" && Array.isArray(value)) message = `${label}, line ${itemIndex + 1}: use at most ${max ?? 0} characters.`;
  else if (tooSmall && Array.isArray(value)) message = `${label}: add at least ${min ?? 1}.`;
  else if (tooBig && Array.isArray(value)) message = `${label}: use at most ${max ?? value.length}.`;
  else if (tooSmall && typeof value === "string") message = `${label} can't be empty. Add a few words.`;
  else if (tooBig && typeof value === "string") message = `${label} is too long: use at most ${max ?? value.length} characters (you have ${value.length}).`;
  return { field: field === "display_name" ? "name" : field, message };
}
function write(manifest: Manifest, by?: CompanionAuthor): WriteResult {
  const dir = folder(manifest.id); if (!dir) return { ok: false, error: "That companion ID is not valid." };
  const parsed = PackageManifest.safeParse(manifest);
  if (!parsed.success) {
    const fields: Record<string, string> = {};
    for (const issue of parsed.error.issues) {
      const item = validationMessage(issue as typeof issue & { minimum?: number; maximum?: number; origin?: string }, manifest);
      if (item && !fields[item.field]) fields[item.field] = item.message;
    }
    const messages = Object.values(fields);
    return { ok: false, error: messages.length ? `${messages.slice(0, 3).join(" ")}` : "The companion is not valid. Check the fields and try again.", ...(messages.length ? { fields } : {}) };
  }
  // SPEECH-STYLE-01: a household-written filler or interjection runs the output floor for every band before it is saved (rule 10); the entry's words are never logged.
  const speechStyle = parsed.data.companion?.speech_style;
  if (speechStyle) {
    const problems = [...checkSpeechStyle(speechStyle), ...floorProblemsForStyle(speechStyle)];
    if (problems.length) return { ok: false, error: problems.slice(0, 3).join(" "), fields: { speech_style: problems[0]! } };
  }
  const link = readLink(manifest.id);
  if (link) {
    // A link never stores a manifest: what differs from the synth becomes its overrides. Audience, status and animation are the synth's.
    const base = baseManifest(link.synth_id);
    if (!base?.companion || !parsed.data.companion) return { ok: false, error: "The synth this companion is based on could not be found." };
    const now = new Date().toISOString();
    const saved = saveLink({ ...link, overrides: overridesFor(base.companion, parsed.data.companion, link.overrides?.look?.own === true), updated_at: now, hlc: nextHlc() });
    if (!saved.ok) return { ok: false, error: saved.error };
    const again = read(link.id);
    return again ? { ok: true, value: again } : { ok: false, error: "The companion could not be read after saving. Try again." };
  }
  const before = readReal(manifest.id);
  try {
    makeDir(dir, { recursive: true });
    const tmp = join(dir, `.manifest-${crypto.randomUUID()}.tmp`);
    writeFileSync(tmp, `${JSON.stringify(parsed.data, null, 2)}\n`, { flag: "wx" });
    renameSync(tmp, join(dir, "manifest.json"));
    // COMP-10: the personality this save replaced is kept (a version is a convenience, so it never fails the save).
    try { if (before?.companion && parsed.data.companion) recordPersonalityVersion(dir, before.companion, parsed.data.companion, by); } catch (error) { console.warn(`[companions] could not keep a personality version for ${manifest.id}: ${error instanceof Error ? error.message : "unknown error"}`); }
    return { ok: true, value: parsed.data };
  } catch { return { ok: false, error: "The companion could not be saved. Check the household data folder and try again." }; }
}
function slug(name: string): string { return name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40).replace(/-+$/g, "") || "companion"; }

export function getHouseholdCompanion(id: string): Manifest | null { return read(id); }
export function householdCompanionAuthorId(id: string): string | null {
  const manifest = read(id); if (!manifest) return null;
  if (manifest.synth?.owner_person_id) return manifest.synth.owner_person_id;
  const dir = folder(id); if (!dir) return null;
  try {
    const value = JSON.parse(readFileSync(join(dir, "owner.json"), "utf8")) as { person_id?: unknown };
    if (typeof value.person_id !== "string") return null;
    if (!SPEC_PERSON_ID.test(value.person_id)) return value.person_id;
    const now = new Date().toISOString();
    const migrated = write({ ...manifest, synth: { based_on: { kind: "none", person_id: null, name: null, refresh: "7d", minor: false }, life: { enabled: true, seed: "" }, subject_id: null, pins: { dials: [], examples: [] }, phrase_sources: {}, forked_from: null, private_to: null, owner_person_id: value.person_id, provenance: "migration:owner-json", created_at: now, updated_at: now, hlc: nextHlc() } });
    if (migrated.ok) rmSync(join(dir, "owner.json"), { force: true });
    return value.person_id;
  } catch { return null; }
}
export function migrateOwnerJsonAll(): number {
  let migrated = 0;
  for (const id of listHouseholdCompanionIds()) {
    const dir = folder(id);
    if (!dir || !existsSync(join(dir, "owner.json"))) continue;
    const before = read(id)?.synth?.owner_person_id;
    if (before) { rmSync(join(dir, "owner.json"), { force: true }); continue; }
    if (householdCompanionAuthorId(id)) migrated++;
  }
  return migrated;
}
export function listHouseholdCompanionIds(): string[] {
  try { return readdirSync(root(), { withFileTypes: true }).filter((entry) => entry.isDirectory() && validId(entry.name) && readReal(entry.name)).map((entry) => entry.name).sort(); }
  catch { return []; }
}
/** Every link folder (any person's), sorted. Synth listings never call this. */
export function listLinkIds(): string[] {
  try { return readdirSync(root(), { withFileTypes: true }).filter((entry) => entry.isDirectory() && validId(entry.name) && readLink(entry.name)).map((entry) => entry.name).sort(); }
  catch { return []; }
}
export function listLinksFor(personId: string): LinkRecord[] {
  return listLinkIds().flatMap((id) => { const link = readLink(id); return link && link.person_id === personId ? [link] : []; });
}
/** The person's link to this synth, if any (one per person per synth). */
export function linkOf(personId: string, synthId: string): LinkRecord | null {
  return listLinksFor(personId).find((link) => link.synth_id === synthId) ?? null;
}
/** Makes a link, or returns the existing one. The caller has already checked the person may use the synth. */
export function createLink(personId: string, synthId: string, provenance = "home:link"): { ok: true; value: LinkRecord; created: boolean } | { ok: false; error: string } {
  const existing = linkOf(personId, synthId); if (existing) return { ok: true, value: existing, created: false };
  const base = baseManifest(synthId); if (!base?.companion) return { ok: false, error: "That synth could not be found. Check its ID and try again." };
  const occupied = new Set([...listPackageIds(), ...listHouseholdCompanionIds(), ...listLinkIds()]);
  let id = "";
  for (let attempt = 0; attempt < 20; attempt++) {
    const suffix = crypto.randomUUID().replace(/-/g, "").slice(0, 6);
    const candidate = `hc-link-${slug(synthId).slice(0, 24).replace(/-+$/g, "")}-${suffix}`;
    if (!occupied.has(candidate)) { id = candidate; break; }
  }
  if (!id) return { ok: false, error: "The companion could not be created. Try again." };
  const now = new Date().toISOString();
  const link: LinkRecord = { id, person_id: personId, synth_id: synthId, overrides: {}, provenance, created_at: now, updated_at: now, hlc: nextHlc() };
  const saved = saveLink(link);
  return saved.ok ? { ok: true, value: link, created: true } : saved;
}
/** Resets one override group (or one persona field) so the link follows the synth again. */
export function resetLinkOverride(id: string, group: "persona" | "voice" | "look" | "speech" | "all", key?: string): { ok: true; value: Manifest } | { ok: false; error: string } {
  const link = readLink(id); if (!link) return { ok: false, error: "That companion could not be found." };
  const overrides = { ...link.overrides } as Record<string, unknown>;
  const current = overrides[group];
  if (group === "persona" && key && current && typeof current === "object") {
    const next = { ...(current as Record<string, unknown>) }; delete next[key];
    if (Object.keys(next).length) overrides.persona = next; else delete overrides.persona;
  } else if (group === "all") { for (const name of Object.keys(overrides)) delete overrides[name]; const dir = folder(id); if (dir) rmSync(join(dir, "look"), { recursive: true, force: true });
  } else if (group === "look") { delete overrides.look; const dir = folder(id); if (dir) rmSync(join(dir, "look"), { recursive: true, force: true }); }
  else delete overrides[group];
  const saved = saveLink({ ...link, overrides: overrides as LinkRecord["overrides"], updated_at: new Date().toISOString(), hlc: nextHlc() });
  const again = saved.ok ? read(id) : null;
  return saved.ok && again ? { ok: true, value: again } : { ok: false, error: saved.ok ? "The companion could not be read after saving. Try again." : saved.error };
}
export function setLinkLookOwn(id: string): void {
  const link = readLink(id); if (!link || link.overrides?.look?.own) return;
  saveLink({ ...link, overrides: { ...link.overrides, look: { own: true } }, updated_at: new Date().toISOString(), hlc: nextHlc() });
}
/** Where a link's inherited files (look, states, pack) live: the synth's folder. Null for a real synth. */
function carriedFieldsEqual(a: Companion, b: Companion): boolean {
  return [...PERSONA_OVERRIDE_KEYS, "voice_id", "speech_style"].every((key) => sameJson((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key]));
}
/** For the one-time fork-to-link migration (linkedCompanionsMigration.ts) only. */
export const linkMigrationApi = { baseManifest, overridesFor, saveLinkFile: saveLink, carriedFieldsEqual };
export function householdCompanionReadFolder(id: string): string | null { return linkAssetFolder(id) ?? folder(id); }
export function linkAssetFolder(id: string): string | null { const base = linkBaseId(id); return base ? folder(base) : null; }
export function createHouseholdCompanion(input: Companion, author: CompanionAuthor, startingAudience: "adult" | "teen" | "all" = "adult", options: { synth?: Partial<Synth>; companion?: Partial<Companion> } = {}): WriteResult {
  const name = typeof input?.display_name === "string" ? input.display_name.trim() : "";
  if (!name) return { ok: false, error: "Name can't be empty. Add a few words.", fields: { name: "Name can't be empty. Add a few words." } };
  const clean: Record<string, unknown> = {};
  for (const [key, raw] of Object.entries(input)) {
    if (typeof raw === "string") { const value = raw.trim(); if (value) clean[key] = value; }
    else if (raw === null) continue;
    else if (Array.isArray(raw)) { const value = raw.map((item) => typeof item === "string" ? item.trim() : item).filter((item) => item !== ""); if (value.length) clean[key] = value; }
    else clean[key] = raw;
  }
  const base = `hc-${slug(name).slice(0, 37).replace(/-+$/g, "")}`;
  const occupied = new Set([...listPackageIds(), ...listHouseholdCompanionIds(), ...listLinkIds()]);
  let id = base, suffix = 2;
  while (occupied.has(id)) { const tail = `-${suffix++}`; id = `${base.slice(0, 40 - tail.length).replace(/-+$/g, "")}${tail}`; }
  const companion = Object.assign({ formality: "neutral", complexity: "standard", engagement: "balanced", filler_density: "light" }, clean, options.companion, { display_name: name, audience: startingAudience, status: options.companion?.status ?? "draft" });
  const now = new Date().toISOString();
  // The synth block carries the owner only for a spec-shaped person id (every real one is, see lib/id.ts);
  // a legacy or test-only id keeps the older owner.json beside the manifest so the author is never lost.
  const specPersonId = typeof author.person_id === "string" && SPEC_PERSON_ID.test(author.person_id);
  const synth = specPersonId ? { based_on: { kind: "none" as const, person_id: null, name: null, refresh: "7d" as const, minor: false }, life: { enabled: true, seed: "" }, subject_id: null, pins: { dials: [], examples: [] }, phrase_sources: {}, forked_from: null, private_to: null, owner_person_id: author.person_id, provenance: "home:companion", created_at: now, updated_at: now, hlc: nextHlc(), ...options.synth } : undefined;
  const manifest = { id, version: "0.1.0", kind: "companion", category: "Fun", display: name, description: typeof clean.tagline === "string" ? clean.tagline : "A companion made at home.", author: author.display_name, license: "AGPL-3.0", homepage: "https://github.com/getmaipai/home", companion, ...(synth ? { synth } : {}), incognito: "unaffected", requires: [], optional: [], platforms: ["home", "bot"], min_role: "adult", consequential: false, offline: "full", config: [], notifications: [], backup: "exclude", background: false, contributes: {}, min_app: "0.1.0", tier: 0, quality_scale: "bronze", channel: "stable" } as unknown as Manifest;
  const result = write(manifest);
  if (result.ok && author.person_id && !synth) {
    const dir = folder(result.value.id)!;
    writeFileSync(join(dir, "owner.json"), `${JSON.stringify({ person_id: author.person_id })}\n`, { flag: "wx" });
  }
  return result;
}
export function updateHouseholdCompanion(id: string, patch: Partial<Companion>, by?: CompanionAuthor): WriteResult {
  const current = read(id); if (!current?.companion) return { ok: false, error: "That household companion could not be found." };
  const allowed = ["display_name", "pronouns", "tagline", "backstory", "interests", "formality", "complexity", "engagement", "filler_density", "clock_style", "hedging", "social", "behavior", "examples", "examples_child", "examples_teen", "examples_adult", "voice_id", "look_prompt", "speech_style", "speech_flavor"] as const;
  const fields = Object.fromEntries(allowed.filter((key) => Object.hasOwn(patch, key)).map((key) => [key, patch[key]]));
  return write({ ...current, companion: { ...current.companion, ...fields } }, by);
}
export function updateHouseholdCompanionSynth(id: string, synth: NonNullable<Manifest["synth"]>, companion?: Companion): WriteResult {
  const current = read(id); if (!current?.companion) return { ok: false, error: "That household companion could not be found." };
  return write({ ...current, companion: companion ?? current.companion, synth });
}
/** Save the screen-three fields while preserving identity data and status until appearance checks pass. */
export function saveHouseholdCompanionPersonality(id: string, patch: Partial<Companion>, by?: CompanionAuthor): WriteResult {
  const current = read(id); if (!current?.companion) return { ok: false, error: "That household companion could not be found." };
  const { status: _status, audience: _audience, pronouns: _pronouns, interests: _interests, ...fields } = patch;
  return write({ ...current, companion: { ...current.companion, ...fields } }, by);
}
/** COMP-10: the kept earlier personalities of a synth, newest first. A link keeps none (its changes are overrides of the synth). */
export function listCompanionPersonalityVersions(id: string): PersonalityVersion[] { const dir = folder(id); return dir && !readLink(id) ? listPersonalityVersions(dir) : []; }
/** COMP-10: Restore writes the old personality through the one save writer, so the current one is kept as a new version first and nothing is lost. */
export function restoreCompanionPersonalityVersion(id: string, versionId: string, by: CompanionAuthor): WriteResult {
  const version = listCompanionPersonalityVersions(id).find((item) => item.id === versionId);
  if (!version) return { ok: false, error: "That earlier version is not here anymore. Open the history again and pick another." };
  const patch = Object.fromEntries(PERSONALITY_VERSION_KEYS.map((key) => [key, version.fields[key]])) as Partial<Companion>;
  return saveHouseholdCompanionPersonality(id, patch, by);
}

export function deleteHouseholdCompanion(id: string): boolean {
  const dir = folder(id); if (!dir || !read(id) || isBundledSynthId(id)) return false; // a shipped synth would only be seeded again at the next boot
  try {
    const remove = sqlite.transaction(() => {
      const rows = sqlite.query("SELECT id FROM memory_records WHERE scope = 'companion' AND companion_id = ? AND deleted_at IS NULL").all(id) as Array<{ id: string }>;
      tombstoneMemoryRecords(rows.map((row) => row.id));
      deleteLook(id);
      rmSync(dir, { recursive: true, force: true });
    });
    remove();
    return true;
  } catch { return false; }
}
/** Boot seeding of a shipped synth (bundledSynthsMigration.ts only): writes `companions/<id>/manifest.json` when the id is a shipped one. */
export function seedBundledSynth(manifest: Manifest): WriteResult { return isBundledSynthId(manifest.id) ? write(manifest) : { ok: false, error: "That is not a shipped synth." }; }
export function readSeededBundledSynth(id: string): Manifest | null { return isBundledSynthId(id) ? readReal(id) : null; }
export function copyHouseholdCompanion(sourceId: string, author: CompanionAuthor, options: CompanionCopyOptions = {}): { ok: true; value: Manifest } | { ok: false; error: string } {
  const manifest = read(sourceId);
  if (!manifest?.companion) return { ok: false, error: "That household companion could not be found." };
  return copyCompanion(manifest.companion, author, options, sourceId);
}
function copyCompanion(source: Companion, author: CompanionAuthor, options: CompanionCopyOptions, sourceId?: string) {
  const now = new Date().toISOString();
  const synth = options.synth ? { ...options.synth, created_at: now, updated_at: now, hlc: nextHlc(), owner_person_id: author.person_id ?? options.synth.owner_person_id, provenance: options.synth.provenance ?? "home:companion-copy" } : undefined;
  const result = createHouseholdCompanion({ ...source, display_name: options.synth?.forked_from ? source.display_name : `${source.display_name} (copy)`, audience: options.keepAudience ? source.audience : "adult", status: options.keepStatus ? source.status : "draft", review: options.keepAudience ? source.review : undefined }, author, options.keepAudience ? source.audience ?? "adult" : "adult", { synth, companion: { status: options.keepStatus ? source.status : "draft", audience: options.keepAudience ? source.audience : "adult" } });
  if (result.ok && options.copyLook && sourceId) {
    const from = folder(sourceId), to = folder(result.value.id);
    if (from && to && existsSync(join(from, "look"))) cpSync(join(from, "look"), join(to, "look"), { recursive: true, errorOnExist: false, force: true });
  }
  return result;
}
/** Moves a companion's audience while keeping its all-ages review on record: used only to hold a companion at a stricter audience until its art can be checked, and to put it back. An admin's own change goes through setHouseholdCompanionAudience. */
export function holdHouseholdCompanionAudience(id: string, audience: "adult" | "teen" | "all"): WriteResult {
  const current = read(id); if (!current?.companion) return { ok: false, error: "That household companion could not be found." };
  return write({ ...current, companion: { ...current.companion, audience } });
}
export function setHouseholdCompanionAudience(id: string, audience: "adult" | "teen" | "all", reviewer?: CompanionAuthor): { ok: true; value: Manifest } | { ok: false; error: string } {
  const current = read(id); if (!current?.companion) return { ok: false, error: "That household companion could not be found." };
  if (audience === "all" && !reviewer?.display_name?.trim()) return { ok: false, error: "A reviewer must confirm an all ages companion." };
  const companion = { ...current.companion, audience, ...(audience === "all" ? { review: { confirmed_by: reviewer!.display_name.trim(), confirmed_at: new Date().toISOString() } } : { review: undefined }) };
  return write({ ...current, companion });
}
export function setHouseholdCompanionStatus(id: string, status: NonNullable<Companion["status"]>): { ok: true; value: Manifest } | { ok: false; error: string } {
  const current = read(id); if (!current?.companion) return { ok: false, error: "That household companion could not be found." };
  return write({ ...current, companion: { ...current.companion, status } });
}
export function setHouseholdCompanionAnimation(id: string, animation: Companion["animation"] | null): { ok: true; value: Manifest } | { ok: false; error: string } {
  const current = read(id); if (!current?.companion) return { ok: false, error: "That household companion could not be found." };
  const next = { ...current, companion: { ...current.companion, ...(animation === null ? { animation: undefined } : { animation }) } };
  return write(next);
}
