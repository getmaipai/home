// PEOPLE-LINK-01 (docs/design/people-companions-picker-2026-12-22.md): every person's chosen companion is a link. A `persona.active_id` that
// names a synth directly (the old "Set as my default" pointer) becomes a link of that synth for that person, and the pointer moves to the link.
// Nothing else moves: chats keep their `companion_id`, person-scope memory is the person's own and is not keyed by it, and the synth's own memory stays on the synth.
// Dry run by default. Idempotent: a pointer that already names a link is skipped. The value each person had is written under data/backups/pointer-links/.
import { writeFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { and, eq, isNull } from "drizzle-orm";
import { db } from "@/db";
import { people, settingsValues } from "@/db/schema";
import { dataDir } from "@/lib/paths";
import { makeDir } from "@/lib/classFolders";
import { createLink, isLinkId } from "@/lib/householdCompanions";
import { setValue } from "@/lib/settings";
import { synthById, maySeeSynth } from "@/lib/synths";
import { reloadPersonas } from "@/lib/persona";
import type { PersonRow } from "@/types";

export type PointerLine = { person_id: string; action: "converted" | "kept" | "skipped"; from?: string; to?: string; note?: string };
export type PointerReport = { applied: boolean; lines: PointerLine[] };

const root = (): string => join(process.env.MAIPAI_DATA_DIR || dataDir, "backups", "pointer-links");
export function recordLastPointerRun(report: PointerReport): void {
  try { makeDir(root(), { recursive: true }); writeFileSync(join(root(), "last-run.json"), JSON.stringify({ at: new Date().toISOString(), ...report }, null, 2)); } catch { /* the record is a convenience */ }
}
export function readLastPointerRun(): (PointerReport & { at: string }) | null {
  try { return JSON.parse(readFileSync(join(root(), "last-run.json"), "utf8")); } catch { return null; }
}

function storedPointer(personId: string): string | null {
  const row = db.select({ value: settingsValues.value }).from(settingsValues).where(and(eq(settingsValues.scope, `person:${personId}`), eq(settingsValues.key, "persona.active_id"))).get();
  if (!row) return null;
  try { const parsed = JSON.parse(row.value as string); return typeof parsed === "string" ? parsed : null; } catch { return typeof row.value === "string" ? row.value : null; }
}

export function migratePointersToLinks(options: { apply?: boolean } = {}): PointerReport {
  const apply = options.apply === true, lines: PointerLine[] = [];
  const everyone = db.select().from(people).where(isNull(people.deletedAt)).all() as PersonRow[];
  let changed = false;
  for (const person of everyone) {
    const from = storedPointer(person.id);
    if (!from) continue;
    if (isLinkId(from)) { lines.push({ person_id: person.id, action: "kept", from, note: "already a person's companion" }); continue; }
    const synth = synthById(from);
    if (!synth) { lines.push({ person_id: person.id, action: "skipped", from, note: "the synth no longer exists" }); continue; }
    if (synth.private_to && synth.private_to !== person.id) { lines.push({ person_id: person.id, action: "skipped", from, note: "the synth is private to someone else" }); continue; }
    if (!maySeeSynth(person, synth) || (synth.persona.status && synth.persona.status !== "ready")) { lines.push({ person_id: person.id, action: "skipped", from, note: "the synth is not available to this person" }); continue; }
    if (!apply) { lines.push({ person_id: person.id, action: "converted", from, note: "would become a link" }); continue; }
    const made = createLink(person.id, from, "migration:pointer-links");
    if (!made.ok) { lines.push({ person_id: person.id, action: "skipped", from, note: made.error }); continue; }
    reloadPersonas();
    makeDir(root(), { recursive: true });
    writeFileSync(join(root(), `${person.id}.json`), JSON.stringify({ person_id: person.id, was: from, link: made.value.id, at: new Date().toISOString() }, null, 2));
    const set = setValue(person, `person:${person.id}`, "persona.active_id", made.value.id);
    if (!set.ok) { lines.push({ person_id: person.id, action: "skipped", from, to: made.value.id, note: set.error }); continue; }
    changed = true;
    lines.push({ person_id: person.id, action: "converted", from, to: made.value.id });
  }
  if (apply && changed) reloadPersonas();
  return { applied: apply, lines };
}
