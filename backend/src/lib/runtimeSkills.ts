// HOME-10: runtime instruction skills. A person writes one in Settings > Skills: a name, a one-line "when to use it" and instruction text.
// It is plain instructions only: nothing here holds a tool, a permission or a safety setting, and the stored record has no field for one.
// The text reaches the chat through the one path installed skills already use (the `writing_format` tool, lib/writingFormats.ts); this file
// only stores the records and says who may see and change them.
//
// Storage and versions follow COMP-10 (lib/companionVersions.ts): one folder per skill under the records folder holding `skill.json` and
// `versions.json` (every save, newest first). Every write, a restore included, goes through saveRuntimeSkill, the one writer.
import { existsSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "@hono/zod-openapi";
import { dataDir } from "@/lib/paths";
import { speakerAgeBand } from "@/lib/ageBand";
import { isOwnerOrAdmin } from "@/lib/access";
import { isAdultBand, isChildBand, isGuestRole } from "@/lib/audience";
import type { PersonRow } from "@/types";
import { makeDir } from "@/lib/classFolders";
import { loadAllSkills } from "@/lib/skills";
import { mayUse } from "@/lib/filter/pass";

export const NAME_MAX = 60;
export const WHEN_MAX = 200;
export const INSTRUCTIONS_MAX = 4000;
export const RUNTIME_SKILL_VERSIONS_KEPT = 1000; // a disk safety ceiling only: a person never reaches it by hand, so history is not cut in practice
export const RUNTIME_SKILLS_MAX = 50;
export const CORRECTION_MAX = 200;
/** The id a Try a phrase draft carries; no stored skill can have it (stored ids are `rs-` plus 8 hex digits). */
export const TRY_SKILL_ID = "rs-try";
const ID_RE = /^rs-[0-9a-f]{8}$/;
const SKILLS_FOLDER = "runtime-skills";

export const runtimeSkillInputSchema = z.object({
  name: z.string().trim().min(1, "Give the skill a name.").max(NAME_MAX, `The name can be at most ${NAME_MAX} characters.`),
  when_to_use: z.string().trim().min(1, "Say in one line when to use it.").max(WHEN_MAX, `"When to use it" can be at most ${WHEN_MAX} characters.`).refine((text) => !/[\r\n]/.test(text), "\"When to use it\" is one line. Remove the line break."),
  instructions: z.string().trim().min(1, "Write the instructions.").max(INSTRUCTIONS_MAX, `The instructions can be at most ${INSTRUCTIONS_MAX} characters.`),
  scope: z.enum(["personal", "household"]).default("personal"),
  child_allowed: z.boolean().default(false),
});
export type RuntimeSkillInput = z.infer<typeof runtimeSkillInputSchema>;
/** A Try a phrase draft: the three texts only. */
export const trySkillSchema = runtimeSkillInputSchema.pick({ name: true, when_to_use: true, instructions: true });
export type TrySkill = z.infer<typeof trySkillSchema>;

export type RuntimeSkill = {
  id: string; name: string; when_to_use: string; instructions: string; scope: "personal" | "household"; owner_id: string; child_allowed: boolean;
  created_at: string; updated_at: string; updated_by: string;
  /** The correction from chat that made the latest save; null after any other save. */
  correction: string | null;
};
export type SkillFields = Pick<RuntimeSkill, "name" | "when_to_use" | "instructions" | "child_allowed">;
export type SkillVersion = { id: string; saved_at: string | null; by_name: string | null; by_person_id: string | null; fields: SkillFields };
type VersionFile = { current: { at: string; by_name: string | null; by_person_id: string | null } | null; versions: SkillVersion[] };
export type SkillResult<T> = { ok: true; value: T } | { ok: false; status: 400 | 403 | 404; error: string };

const fail = (status: 400 | 403 | 404, error: string): { ok: false; status: 400 | 403 | 404; error: string } => ({ ok: false, status, error });
const root = () => join(dataDir, SKILLS_FOLDER);
export function runtimeSkillFolder(id: string): string { return join(root(), id); }
export const isRuntimeSkillId = (id: unknown): id is string => typeof id === "string" && ID_RE.test(id);

let cache: Map<string, RuntimeSkill> | null = null;
export function __resetRuntimeSkillsForTests(): void { cache = null; }

function readSkill(id: string): RuntimeSkill | null {
  try {
    const raw = JSON.parse(readFileSync(join(runtimeSkillFolder(id), "skill.json"), "utf8")) as Partial<RuntimeSkill>;
    if (raw.id !== id || typeof raw.name !== "string" || typeof raw.when_to_use !== "string" || typeof raw.instructions !== "string" || typeof raw.owner_id !== "string") return null;
    return {
      id, name: raw.name, when_to_use: raw.when_to_use, instructions: raw.instructions, scope: raw.scope === "household" ? "household" : "personal", owner_id: raw.owner_id,
      child_allowed: raw.child_allowed === true, created_at: String(raw.created_at ?? ""), updated_at: String(raw.updated_at ?? ""), updated_by: String(raw.updated_by ?? ""),
      correction: typeof raw.correction === "string" ? raw.correction : null,
    };
  } catch { return null; }
}
function all(): Map<string, RuntimeSkill> {
  if (cache) return cache;
  const found = new Map<string, RuntimeSkill>();
  if (existsSync(root())) {
    for (const entry of readdirSync(root(), { withFileTypes: true })) {
      if (!entry.isDirectory() || !isRuntimeSkillId(entry.name)) continue;
      const skill = readSkill(entry.name);
      if (skill) found.set(skill.id, skill);
    }
  }
  cache = found;
  return found;
}
function writeJson(dir: string, file: string, value: unknown): void {
  makeDir(dir, { recursive: true });
  const tmp = join(dir, `.${file}-${crypto.randomUUID()}.tmp`);
  writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`, { flag: "wx" });
  renameSync(tmp, join(dir, file));
}
function loadVersions(id: string): VersionFile {
  try {
    const raw = JSON.parse(readFileSync(join(runtimeSkillFolder(id), "versions.json"), "utf8")) as Partial<VersionFile>;
    return { current: raw.current ?? null, versions: Array.isArray(raw.versions) ? raw.versions : [] };
  } catch { return { current: null, versions: [] }; }
}
const fieldsOf = (skill: SkillFields): SkillFields => ({ name: skill.name, when_to_use: skill.when_to_use, instructions: skill.instructions, child_allowed: skill.child_allowed });

/** Newest first. */
export function listRuntimeSkillVersions(id: string): SkillVersion[] { return isRuntimeSkillId(id) ? loadVersions(id).versions : []; }
export function getRuntimeSkill(id: string): RuntimeSkill | null { return isRuntimeSkillId(id) ? all().get(id) ?? null : null; }
export function listAllRuntimeSkills(): RuntimeSkill[] { return [...all().values()].sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id)); }

// ---- who may do what -------------------------------------------------------------------------------------------------------------

/** An adult by band who is not a guest: the only people who write skills. */
export function mayWriteSkills(actor: PersonRow): boolean { return isAdultBand(speakerAgeBand(actor, new Date())) && !isGuestRole(actor.role); }
/** The skills a person sees in Settings: every household skill and their own personal ones. */
export function isVisibleTo(actor: Pick<PersonRow, "id">, skill: RuntimeSkill): boolean { return skill.scope === "household" || skill.owner_id === actor.id; }
export function mayEditSkill(actor: PersonRow, skill: RuntimeSkill): boolean {
  return mayWriteSkills(actor) && (skill.scope === "household" ? isOwnerOrAdmin(actor) || skill.owner_id === actor.id : skill.owner_id === actor.id);
}
export function skillsVisibleTo(actor: PersonRow): RuntimeSkill[] { return mayWriteSkills(actor) ? listAllRuntimeSkills().filter((skill) => isVisibleTo(actor, skill)) : []; }

/** The skills a person's chat may use: visible to them, never for a guest, and for a child only when an adult marked it allowed. */
export function skillsAvailableTo(actor: PersonRow): RuntimeSkill[] {
  if (isGuestRole(actor.role)) return [];
  const band = speakerAgeBand(actor, new Date());
  return listAllRuntimeSkills().filter((skill) => isVisibleTo(actor, skill) && (!isChildBand(band) || skill.child_allowed));
}

// ---- one skill naming another (@skill-name) ----------------------------------------------------------------------------------------

/** All the text one load may bring in: the skill asked for plus every one it names. */
export const LOADED_SKILLS_MAX_CHARS = 8000;
// Not after a letter, digit, dot, slash or another @, so an email or web address is not a reference.
const REFERENCE_RE = /(?<![\p{L}\p{N}_.@/-])@([\p{L}\p{N}]+(?:[-_]+[\p{L}\p{N}]+)*)/gu;
const skillSlug = (name: string): string => name.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-+|-+$/g, "");
/** The skills a text names, in order, each once. */
function skillReferences(text: string): string[] { return [...new Set([...text.matchAll(REFERENCE_RE)].map((match) => skillSlug(match[1]!)))]; }

/** A skill as a load sees it. `expands` is true for a household's own skill: a package's text is never read for references. */
export type LoadableSkill = { id: string; name: string; instructions: string; expands: boolean };
type Candidate = LoadableSkill & { keys: string[] };

/** Every skill this person may use, the only ones a reference can reach: their own first, then the household's, then installed packages. */
function referenceCandidates(actor: PersonRow): Candidate[] {
  const own = skillsAvailableTo(actor).sort((a, b) => Number(b.owner_id === actor.id) - Number(a.owner_id === actor.id));
  const runtime = own.map(({ id, name, instructions }) => ({ id, name, instructions, expands: true, keys: [skillSlug(name)] }));
  const packages = loadAllSkills().filter((skill) => mayUse(actor, skill.manifest.id))
    .map((skill) => ({ id: skill.manifest.id, name: skill.manifest.display, instructions: skill.body, expands: false, keys: [skill.manifest.id, skillSlug(skill.manifest.display)] }));
  return [...runtime, ...packages];
}

/** The skill and everything it names, breadth first, each once (so a cycle ends), under one size cap. */
export function loadWithReferences(root: LoadableSkill, actor: PersonRow | undefined): { loaded: LoadableSkill[]; notLoaded: string[] } {
  const loaded = [root], notLoaded = new Set<string>(), seen = new Set([root.id]);
  const candidates = actor ? referenceCandidates(actor) : [];
  let size = root.instructions.length;
  for (let i = 0; i < loaded.length; i += 1) {
    if (!loaded[i]!.expands) continue;
    for (const slug of skillReferences(loaded[i]!.instructions)) {
      const found = candidates.find((item) => item.keys.includes(slug));
      // The same words whether it is missing or only hidden from this person.
      if (!found) { notLoaded.add(`@${slug} (not available)`); continue; }
      if (seen.has(found.id)) continue;
      seen.add(found.id);
      if (size + found.instructions.length > LOADED_SKILLS_MAX_CHARS) { notLoaded.add(`${found.name} (too large to load with the others)`); continue; }
      size += found.instructions.length;
      loaded.push(found);
    }
  }
  return { loaded, notLoaded: [...notLoaded] };
}

/** Why a save is refused: its text names a skill the writer cannot use. A skill may name itself. */
function missingReference(actor: PersonRow, instructions: string, ownName: string): string | null {
  const known = new Set([skillSlug(ownName), ...referenceCandidates(actor).flatMap((item) => item.keys)]);
  const missing = skillReferences(instructions).find((slug) => !known.has(slug));
  return missing ? `There is no skill called "${missing}" that you can use. Fix the name, save that skill first, or remove the @.` : null;
}

// ---- writing ---------------------------------------------------------------------------------------------------------------------

/** The one writer. Keeps the text a save replaces; a save that changes nothing keeps nothing. */
function writeSkill(next: RuntimeSkill, before: RuntimeSkill | null, by: PersonRow): void {
  const dir = runtimeSkillFolder(next.id);
  if (before && JSON.stringify(fieldsOf(before)) !== JSON.stringify(fieldsOf(next))) {
    const file = loadVersions(next.id);
    const entry: SkillVersion = { id: `sv-${crypto.randomUUID().slice(0, 8)}`, saved_at: file.current?.at ?? before.updated_at ?? null, by_name: file.current?.by_name ?? before.updated_by ?? null, by_person_id: file.current?.by_person_id ?? null, fields: fieldsOf(before) };
    writeJson(dir, "versions.json", { current: { at: next.updated_at, by_name: by.displayName, by_person_id: by.id }, versions: [entry, ...file.versions].slice(0, RUNTIME_SKILL_VERSIONS_KEPT) } satisfies VersionFile);
  } else if (before) {
    const file = loadVersions(next.id);
    if (file.current || file.versions.length > 0) writeJson(dir, "versions.json", { ...file, current: { at: next.updated_at, by_name: by.displayName, by_person_id: by.id } });
  }
  writeJson(dir, "skill.json", next);
  all().set(next.id, next);
}

export function createRuntimeSkill(actor: PersonRow, raw: unknown): SkillResult<RuntimeSkill> {
  if (!mayWriteSkills(actor)) return fail(403, "Only an adult can write a skill.");
  const parsed = runtimeSkillInputSchema.safeParse(raw);
  if (!parsed.success) return fail(400, parsed.error.issues[0]?.message ?? "That skill could not be read.");
  if (parsed.data.scope === "household" && !isOwnerOrAdmin(actor)) return fail(403, "Only an owner or an admin can write a skill for the whole household. Choose \"Just me\" or ask an admin.");
  const missing = missingReference(actor, parsed.data.instructions, parsed.data.name);
  if (missing) return fail(400, missing);
  if (all().size >= RUNTIME_SKILLS_MAX) return fail(400, `This home already has ${RUNTIME_SKILLS_MAX} skills. Delete one you no longer use, then save again.`);
  const stamp = new Date().toISOString();
  const skill: RuntimeSkill = { id: `rs-${crypto.randomUUID().replaceAll("-", "").slice(0, 8)}`, ...parsed.data, owner_id: actor.id, created_at: stamp, updated_at: stamp, updated_by: actor.displayName, correction: null };
  writeSkill(skill, null, actor);
  return { ok: true, value: skill };
}

function editable(actor: PersonRow, id: string): SkillResult<RuntimeSkill> {
  if (!mayWriteSkills(actor)) return fail(403, "Only an adult can change a skill.");
  const skill = getRuntimeSkill(id);
  if (!skill || !isVisibleTo(actor, skill)) return fail(404, "That skill is not here anymore. Reload the list and pick another.");
  if (!mayEditSkill(actor, skill)) return fail(403, "Only the person who wrote this skill, or an owner or an admin for a household skill, can change it.");
  return { ok: true, value: skill };
}

/** The one save path: the edit form, Restore and a correction from chat all end here. The scope of a skill never changes after it is made. */
export function saveRuntimeSkill(actor: PersonRow, id: string, raw: unknown, correction: string | null = null): SkillResult<RuntimeSkill> {
  const found = editable(actor, id);
  if (!found.ok) return found;
  const parsed = runtimeSkillInputSchema.safeParse({ scope: found.value.scope, ...(raw as object) });
  if (!parsed.success) return fail(400, parsed.error.issues[0]?.message ?? "That skill could not be read.");
  const missing = missingReference(actor, parsed.data.instructions, parsed.data.name);
  if (missing) return fail(400, missing);
  const next: RuntimeSkill = { ...found.value, name: parsed.data.name, when_to_use: parsed.data.when_to_use, instructions: parsed.data.instructions, child_allowed: parsed.data.child_allowed, updated_at: new Date().toISOString(), updated_by: actor.displayName, correction };
  writeSkill(next, found.value, actor);
  return { ok: true, value: next };
}

/** A person's correction of a reply that used their skill, kept as one plain line at the end of its instructions (never a rewrite, so a
 * correction cannot lose what the person wrote). Stricter than editing: only the skill's own writer, not an admin. */
export function correctRuntimeSkill(actor: PersonRow, id: string, raw: string): SkillResult<RuntimeSkill> {
  const found = editable(actor, id);
  if (!found.ok) return found;
  const skill = found.value;
  if (skill.owner_id !== actor.id) return fail(403, "Only the person who wrote this skill can change it by correcting a reply.");
  const correction = raw.replace(/\s+/g, " ").trim();
  if (!correction || correction.length > CORRECTION_MAX) return fail(400, `A correction is one short line of at most ${CORRECTION_MAX} characters.`);
  const line = `- ${correction}`;
  if (skill.instructions.split("\n").includes(line)) return { ok: true, value: skill };
  return saveRuntimeSkill(actor, id, { ...fieldsOf(skill), instructions: `${skill.instructions}\n${line}` }, correction);
}

export function restoreRuntimeSkillVersion(actor: PersonRow, id: string, versionId: string): SkillResult<RuntimeSkill> {
  const found = editable(actor, id);
  if (!found.ok) return found;
  const version = listRuntimeSkillVersions(id).find((item) => item.id === versionId);
  if (!version) return fail(404, "That earlier version is not here anymore. Open the history again and pick another.");
  return saveRuntimeSkill(actor, id, version.fields);
}

export function deleteRuntimeSkill(actor: PersonRow, id: string): SkillResult<{ id: string }> {
  const found = editable(actor, id);
  if (!found.ok) return found;
  rmSync(runtimeSkillFolder(id), { recursive: true, force: true });
  all().delete(id);
  return { ok: true, value: { id } };
}
