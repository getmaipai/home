// BUNDLED-SYNTH-01 (docs/design/bundled-synths-and-bots-2026-12-22.md): the companions Home ships as packages are ordinary synths. Each keeps its
// package id as its synth id (so every chat, memory, setting and robot key that names it stays valid) and gets a household folder at boot, which
// then wins over the package everywhere. Idempotent: an existing folder is never overwritten, and a folder nobody edited is refreshed only when the
// package changed. A backup of a refreshed manifest goes under data/backups/bundled-synths/. The receipt names synths and counts, never a person.
import { copyFileSync, cpSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { and, eq, isNull } from "drizzle-orm";
import { db } from "@/db";
import { mediaSubjects, people } from "@/db/schema";
import { dataDir } from "@/lib/paths";
import { makeDir } from "@/lib/classFolders";
import { loadManifestOnly } from "@/lib/plugins";
import { resolvePackageDir } from "@/lib/packageResolve";
import { bundledSynthIds, householdCompanionFolder, readSeededBundledSynth, seedBundledSynth } from "@/lib/householdCompanions";
import { nextHlc } from "@/lib/hlc";
import { reloadPersonas } from "@/lib/persona";
import type { PackageManifest } from "@maipai/spec/gen/ts/manifest.js";

export type BundledLine = { id: string; action: "seeded" | "refreshed" | "kept" | "skipped"; note?: string };
export type BundledReport = { applied: boolean; lines: BundledLine[] };
const MARKER = ".from-package";
const sha = (value: unknown): string => createHash("sha256").update(JSON.stringify(value)).digest("hex");
function backupRoot(): string { return join(process.env.MAIPAI_DATA_DIR || dataDir, "backups", "bundled-synths"); }
export function recordLastBundledRun(report: BundledReport): void {
  try { makeDir(backupRoot(), { recursive: true }); writeFileSync(join(backupRoot(), "last-run.json"), JSON.stringify({ at: new Date().toISOString(), ...report }, null, 2)); } catch { /* the receipt is a convenience; the folders are the record */ }
}
export function readLastBundledRun(): (BundledReport & { at: string }) | null {
  try { return JSON.parse(readFileSync(join(backupRoot(), "last-run.json"), "utf8")); } catch { return null; }
}
function ownerId(): string { return db.select({ id: people.id }).from(people).where(and(eq(people.role, "owner"), isNull(people.deletedAt))).get()?.id ?? "person-unknown"; }
function subjectOf(id: string): string | null { return db.select({ id: mediaSubjects.id }).from(mediaSubjects).where(eq(mediaSubjects.synthId, id)).get()?.id ?? null; }
function readMarker(dir: string): { package_sha: string; written_sha: string } | null {
  try { const value = JSON.parse(readFileSync(join(dir, MARKER), "utf8")); return typeof value.package_sha === "string" && typeof value.written_sha === "string" ? value : null; } catch { return null; }
}

/** The package's own asset folders (Tessa's animation) go beside the synth's manifest, where every reader of a synth's files looks. */
function copyAssets(id: string, dir: string): void {
  try {
    const from = resolvePackageDir(id);
    for (const name of readdirSync(from)) if (statSync(join(from, name)).isDirectory() && name !== "node_modules") cpSync(join(from, name), join(dir, name), { recursive: true, force: true });
  } catch { /* a package without assets has nothing to copy */ }
}

export function seedBundledSynths(options: { apply?: boolean } = {}): BundledReport {
  const apply = options.apply === true, lines: BundledLine[] = [];
  let changed = false;
  for (const id of bundledSynthIds()) {
    const loaded = loadManifestOnly(id), dir = householdCompanionFolder(id);
    if (!loaded.ok || !loaded.value.companion || !dir) { lines.push({ id, action: "skipped", note: "its package could not be read" }); continue; }
    const pkg = loaded.value, packageSha = sha(pkg), existing = readSeededBundledSynth(id), marker = readMarker(dir);
    if (existing) {
      if (!marker || marker.package_sha === packageSha || sha(existing) !== marker.written_sha) { lines.push({ id, action: "kept" }); continue; }
      // Untouched since it was written and the package moved on: take the package's companion, keep the synth block (owner, subject, pins).
      if (apply) {
        const backup = join(backupRoot(), id); makeDir(backup, { recursive: true }); copyFileSync(join(dir, "manifest.json"), join(backup, `manifest-${Date.now()}.json`));
        const wrote = seedBundledSynth({ ...pkg, synth: existing.synth } as PackageManifest);
        const again = wrote.ok ? readSeededBundledSynth(id) : null;
        if (again) copyAssets(id, dir);
        if (!again) { lines.push({ id, action: "skipped", note: "the refreshed synth could not be saved, so it was left as it was" }); continue; }
        writeFileSync(join(dir, MARKER), JSON.stringify({ package_sha: packageSha, written_sha: sha(again) }));
        changed = true;
      }
      lines.push({ id, action: "refreshed" });
      continue;
    }
    if (apply) {
      const now = new Date().toISOString();
      const synth = { based_on: { kind: "none" as const, person_id: null, name: null, refresh: "7d" as const, minor: false }, life: { enabled: true, seed: "" }, pins: { dials: [], examples: [] }, phrase_sources: {}, ...(pkg.synth ?? {}), subject_id: subjectOf(id), forked_from: null, private_to: null, owner_person_id: ownerId(), provenance: "migration:bundled-synth", created_at: now, updated_at: now, hlc: nextHlc() };
      const wrote = seedBundledSynth({ ...pkg, synth } as PackageManifest);
      const again = wrote.ok ? readSeededBundledSynth(id) : null;
      if (!again) { lines.push({ id, action: "skipped", note: wrote.ok ? "the saved synth could not be read back" : wrote.error }); continue; }
      copyAssets(id, dir);
      writeFileSync(join(dir, MARKER), JSON.stringify({ package_sha: packageSha, written_sha: sha(again) }));
      changed = true;
    }
    lines.push({ id, action: "seeded" });
  }
  if (apply && changed) reloadPersonas();
  return { applied: apply, lines };
}
