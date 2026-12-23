import { existsSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

// COMP-10: a companion's personality keeps its earlier versions in the companion's own folder (personality-versions.json), so they move,
// back up and delete with the companion. Every write path (the save screen, the field editor and Restore) goes through householdCompanions'
// one writer, which calls recordPersonalityVersion; there is no second write path for a restore.

/** The fields that make up a personality version. The name, the look prompt, the audience and the status are not part of it. */
export const PERSONALITY_VERSION_KEYS = ["tagline", "backstory", "formality", "complexity", "engagement", "filler_density", "clock_style", "hedging", "social", "behavior", "examples", "examples_child", "examples_teen", "examples_adult", "voice_id", "speech_style", "speech_flavor"] as const;
export const PERSONALITY_VERSIONS_KEPT = 20;
const FILE = "personality-versions.json";

export type PersonalityFields = Partial<Record<(typeof PERSONALITY_VERSION_KEYS)[number], unknown>>;
export type VersionAuthor = { display_name: string; person_id?: string };
export type PersonalityVersion = { id: string; saved_at: string | null; by_name: string | null; by_person_id: string | null; fields: PersonalityFields };
type VersionFile = { current: { at: string; by_name: string | null; by_person_id: string | null } | null; versions: PersonalityVersion[] };

export function personalityFieldsOf(companion: object): PersonalityFields {
  const out: PersonalityFields = {};
  for (const key of PERSONALITY_VERSION_KEYS) { const value = (companion as Record<string, unknown>)[key]; if (value !== undefined) out[key] = value; }
  return out;
}
function load(dir: string): VersionFile {
  try {
    const raw = JSON.parse(readFileSync(join(dir, FILE), "utf8")) as Partial<VersionFile>;
    return { current: raw.current ?? null, versions: Array.isArray(raw.versions) ? raw.versions : [] };
  } catch { return { current: null, versions: [] }; }
}
/** Newest first. */
export function listPersonalityVersions(dir: string): PersonalityVersion[] { return load(dir).versions; }

/** Keep the personality a save is about to replace. A save that changes nothing in the personality keeps nothing. */
export function recordPersonalityVersion(dir: string, before: object, after: object, by?: VersionAuthor): void {
  const was = personalityFieldsOf(before);
  if (JSON.stringify(was) === JSON.stringify(personalityFieldsOf(after))) return;
  const file = load(dir);
  let wasAt: string | null = file.current?.at ?? null;
  if (!wasAt) { try { wasAt = statSync(join(dir, "manifest.json")).mtime.toISOString(); } catch { wasAt = null; } }
  const entry: PersonalityVersion = { id: `pv-${crypto.randomUUID().slice(0, 8)}`, saved_at: wasAt, by_name: file.current?.by_name ?? null, by_person_id: file.current?.by_person_id ?? null, fields: was };
  const next: VersionFile = { current: { at: new Date().toISOString(), by_name: by?.display_name ?? null, by_person_id: by?.person_id ?? null }, versions: [entry, ...file.versions].slice(0, PERSONALITY_VERSIONS_KEPT) };
  const tmp = join(dir, `.versions-${crypto.randomUUID()}.tmp`);
  writeFileSync(tmp, `${JSON.stringify(next, null, 2)}\n`, { flag: "wx" });
  renameSync(tmp, join(dir, FILE));
}
export function hasVersionFile(dir: string): boolean { return existsSync(join(dir, FILE)); }
