// LINK-01 (docs/design/linked-companions-2026-12-22.md section 5): turns every private fork into a link, in place.
// A fork's id becomes the link's id, so memories, chats, tasks, settings keys and `persona.active_id` stay valid with no rewrite and no row can be lost.
// Two forks of one synth by one person merge into one link only when their overrides are equal; the second's `companion_id` rows move to the first.
// Dry run by default. Idempotent: a folder that already has link.json is skipped. A backup of every touched manifest goes under data/backups/linked-companions/.
import { copyFileSync, cpSync, existsSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { and, eq, isNull } from "drizzle-orm";
import { db, sqlite } from "@/db";
import { people } from "@/db/schema";
import { dataDir } from "@/lib/paths";
import { makeDir } from "@/lib/classFolders";
import { getHouseholdCompanion, householdCompanionFolder, linkOf, listHouseholdCompanionIds, linkMigrationApi } from "@/lib/householdCompanions";
import { getDeviceSettingValue, getPersonSettingValue, setValue } from "@/lib/settings";
import { listDevicesByKind } from "@/lib/devices";
import { ROBOT_COMPANION_KEY, ROBOT_GUISE_KEY } from "@/lib/robotCompanion";
import { reloadPersonas } from "@/lib/persona";
import type { PersonRow } from "@/types";

export type MigrationLine = { id: string; action: "converted" | "merged" | "kept" | "skipped"; synth_id?: string; person_id?: string; overrides?: string[]; moved_rows?: number; note?: string };
export type MigrationReport = { applied: boolean; lines: MigrationLine[]; repoints: string[] };

/** The last boot run's result, kept where an admin can read it (GET /api/companions/my/link-migration) when the hub log is closed. */
export function recordLastMigration(report: MigrationReport): void {
  try { makeDir(backupRoot(), { recursive: true }); writeFileSync(join(backupRoot(), "last-run.json"), JSON.stringify({ at: new Date().toISOString(), ...report }, null, 2)); } catch { /* the record is advisory */ }
}
export function readLastMigration(): (MigrationReport & { at: string }) | null {
  try { return JSON.parse(readFileSync(join(backupRoot(), "last-run.json"), "utf8")); } catch { return null; }
}

const SPEC_PERSON_ID = /^person-[a-z0-9]{6,}$/;
function backupRoot(): string { return join(process.env.MAIPAI_DATA_DIR || dataDir, "backups", "linked-companions"); }
function treeSignature(dir: string): string {
  if (!existsSync(dir)) return "";
  const out: string[] = [];
  const walk = (path: string, rel: string) => { for (const name of readdirSync(path).sort()) { const full = join(path, name), stat = statSync(full); if (stat.isDirectory()) walk(full, `${rel}${name}/`); else out.push(`${rel}${name}:${stat.size}`); } };
  walk(dir, "");
  return out.join("|");
}
function companionIdTables(): string[] {
  const tables = sqlite.query("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all() as Array<{ name: string }>;
  return tables.filter((table) => (sqlite.query(`PRAGMA table_info("${table.name.replace(/"/g, "")}")`).all() as Array<{ name: string }>).some((column) => column.name === "companion_id")).map((table) => table.name);
}
function ownerActor(): PersonRow | null { return (db.select().from(people).where(and(eq(people.role, "owner"), isNull(people.deletedAt))).get() as PersonRow | undefined) ?? null; }

export function migrateForksToLinks(options: { apply?: boolean } = {}): MigrationReport {
  const apply = options.apply === true, lines: MigrationLine[] = [], repoints: string[] = [];
  const api = linkMigrationApi;
  const candidates = listHouseholdCompanionIds().flatMap((id) => {
    const manifest = getHouseholdCompanion(id), synth = manifest?.synth;
    return manifest?.companion && synth?.forked_from && synth.private_to ? [{ id, manifest, synth }] : [];
  });
  // Primary first: the fork a person has selected, then the oldest.
  const sorted = candidates.sort((a, b) => a.synth.created_at.localeCompare(b.synth.created_at));
  const actor = ownerActor();
  let changed = false;
  for (const fork of sorted) {
    const { id, manifest, synth } = fork;
    const personId = synth.private_to!;
    if (!SPEC_PERSON_ID.test(personId)) { lines.push({ id, action: "skipped", note: "owner id is not a person id" }); continue; }
    // A fork of a fork follows the chain to the first synth that is not a private fork.
    let baseId = synth.forked_from!;
    for (let hops = 0; hops < 5; hops++) { const b = getHouseholdCompanion(baseId)?.synth; if (b?.forked_from && b.private_to) baseId = b.forked_from; else break; }
    const base = api.baseManifest(baseId);
    if (!base?.companion) { lines.push({ id, action: "kept", synth_id: baseId, note: "its base synth no longer exists, so it stays a synth of its own" }); continue; }
    const overrides = api.overridesFor(base.companion, manifest.companion!, false);
    const forkFolder = householdCompanionFolder(id)!;
    const baseFolder = householdCompanionFolder(baseId);
    const ownLook = treeSignature(join(forkFolder, "look")) !== "" && treeSignature(join(forkFolder, "look")) !== treeSignature(baseFolder ? join(baseFolder, "look") : "");
    if (ownLook) overrides.look = { own: true };
    const keys = [...Object.keys(overrides.persona ?? {}), ...(overrides.voice ? ["voice"] : []), ...(overrides.speech ? ["speech"] : []), ...(ownLook ? ["look"] : [])];
    const existing = linkOf(personId, baseId);
    if (existing) {
      // A second fork of the same synth by the same person: merge only when it adds nothing the first link lacks.
      if (JSON.stringify(existing.overrides ?? {}) !== JSON.stringify(overrides) || ownLook) { lines.push({ id, action: "kept", synth_id: baseId, person_id: personId, overrides: keys, note: `a second companion from ${baseId} with different changes; kept as it is` }); continue; }
      let moved = 0;
      if (apply) {
        const backup = join(backupRoot(), id); makeDir(backup, { recursive: true }); copyFileSync(join(forkFolder, "manifest.json"), join(backup, "manifest.json"));
        for (const table of companionIdTables()) { const rows = sqlite.query(`SELECT COUNT(*) AS n FROM "${table}" WHERE companion_id = ?`).get(id) as { n: number }; moved += rows.n; sqlite.query(`UPDATE "${table}" SET companion_id = ? WHERE companion_id = ?`).run(existing.id, id); }
        if (actor) repointSettings(actor, personId, id, existing.id, repoints);
        rmSync(forkFolder, { recursive: true, force: true }); changed = true;
      }
      lines.push({ id, action: "merged", synth_id: baseId, person_id: personId, moved_rows: moved, note: `merged into ${existing.id}` });
      continue;
    }
    if (apply) {
      const backup = join(backupRoot(), id); makeDir(backup, { recursive: true });
      copyFileSync(join(forkFolder, "manifest.json"), join(backup, "manifest.json"));
      if (existsSync(join(forkFolder, "look"))) cpSync(join(forkFolder, "look"), join(backup, "look"), { recursive: true });
      const now = new Date().toISOString();
      const wrote = api.saveLinkFile({ id, person_id: personId, synth_id: baseId, overrides, provenance: "migration:linked-companions", created_at: synth.created_at ?? now, updated_at: now, hlc: synth.hlc });
      if (!wrote.ok) { lines.push({ id, action: "skipped", note: wrote.error }); continue; }
      // Verify before the old manifest goes: the resolved companion must equal the fork's on every field a link can carry.
      const resolved = getHouseholdCompanion(id)?.companion;
      const same = !!resolved && api.carriedFieldsEqual(resolved, manifest.companion!);
      if (!same) { rmSync(join(forkFolder, "link.json"), { force: true }); lines.push({ id, action: "skipped", synth_id: baseId, note: "the link did not reproduce the fork exactly, so nothing was changed" }); continue; }
      rmSync(join(forkFolder, "manifest.json"), { force: true });
      if (!ownLook) rmSync(join(forkFolder, "look"), { recursive: true, force: true });
      if (actor) robotRepoints(id, baseId, actor, repoints);
      changed = true;
    }
    lines.push({ id, action: "converted", synth_id: baseId, person_id: personId, overrides: keys });
  }
  if (apply && changed) reloadPersonas();
  return { applied: apply, lines, repoints };
}

/** A robot that names a converted id goes back to the base synth: a robot never takes a person's link. */
function robotRepoints(id: string, baseId: string, actor: PersonRow, log: string[]): void {
  for (const device of listDevicesByKind("robot")) {
    for (const key of [ROBOT_COMPANION_KEY, ROBOT_GUISE_KEY]) {
      if (getDeviceSettingValue(device.id, key) !== id) continue;
      const result = setValue(actor, `device:${device.id}`, key, baseId);
      log.push(`${device.id} ${key}: ${id} -> ${baseId}${result.ok ? "" : " (failed)"}`);
    }
  }
}
function repointSettings(actor: PersonRow, personId: string, from: string, to: string, log: string[]): void {
  const person = db.select().from(people).where(eq(people.id, personId)).get() as PersonRow | undefined;
  if (person && getPersonSettingValue(person, "persona.active_id") === from) { setValue(actor, `person:${personId}`, "persona.active_id", to); log.push(`person ${personId} persona.active_id: ${from} -> ${to}`); }
  robotRepoints(from, to, actor, log);
}
