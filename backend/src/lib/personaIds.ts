// The ids of the companions that can be picked right now (bundled and ready household ones). persona.ts keeps it current; settings.ts reads it,
// so the settings writer needs no import of persona.ts (which would pull the package host into every settings import).
// Seeded by reading each bundled package's own manifest.json under backend/packages/ with synchronous node:fs at module load (the same
// scan lib/persona.ts does through lib/plugins.ts), so `range.options` is never empty even when this module loads before persona.ts
// (import order must not decide whether `gen:settings` sees options) and there is no second copy of the companion list to drift.
// persona.ts's refresh replaces the set contents with the live catalog once it loads, keeping both in sync.
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { PACKAGES_DIR } from "@/lib/paths";

function shippedCompanionIds(): string[] {
  const ids: string[] = [];
  let entries;
  try {
    entries = readdirSync(PACKAGES_DIR, { withFileTypes: true });
  } catch {
    return ids;
  }
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    if (!entry.isDirectory()) continue;
    try {
      const manifest = JSON.parse(readFileSync(join(PACKAGES_DIR, entry.name, "manifest.json"), "utf8")) as { kind?: unknown; id?: unknown };
      if (manifest.kind === "companion" && typeof manifest.id === "string") ids.push(manifest.id);
    } catch {
      // A malformed or missing manifest skips this package rather than refusing to boot here; persona.ts owns the loud failure path.
    }
  }
  return ids;
}

export const LIVE_PERSONA_IDS = new Set<string>(shippedCompanionIds());
// A person's initial companion and fallback for stale stored selections.
export const STARTING_PERSONA_ID = "tessa";