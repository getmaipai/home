// VOICES-10: installed catalog voice packages as voice sources. A package of kind `voice` whose `voices.json` rows carry a clip
// (a `VoiceLibraryEntry` each, built at pack time by the catalog's `tools/src/voice-library.ts`) is one source: its clips are files
// inside the installed package folder (VOICES-05 install), so listing and playing never leave this computer.
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { isAbsolute, join, resolve, sep } from "node:path";
import { VoiceLibraryEntry as EntrySchema } from "@maipai/spec/gen/ts/voice-library-entry.js";
import { listInstalledPackageIds, resolvePackageDir } from "@/lib/packageResolve";
import { VoiceSourceError, type VoiceClip, type VoiceLibraryEntry, type VoiceSource } from "@/lib/voiceSources/types";

export interface PackDeps { ids: () => string[]; dir: (id: string) => string }
const defaultDeps: PackDeps = { ids: listInstalledPackageIds, dir: resolvePackageDir };
const MEDIA_BY_ENDING: Record<string, string> = { flac: "audio/flac", wav: "audio/wav", mp3: "audio/mpeg" };

function readJson(path: string): unknown {
  try { return JSON.parse(readFileSync(path, "utf-8")); } catch { return null; }
}

/** The rows of one installed pack that are valid entries of the pack's own source; a bad row is logged and skipped, never fatal. */
export function packEntries(packId: string, dir: string): { sourceId: string; entries: VoiceLibraryEntry[]; skipped: string[] } | null {
  const manifest = readJson(join(dir, "manifest.json")) as { kind?: unknown } | null;
  if (manifest?.kind !== "voice") return null;
  const file = readJson(join(dir, "voices.json")) as { source?: { id?: unknown }; voices?: unknown } | null;
  if (!file || !Array.isArray(file.voices)) return null;
  const sourceId = typeof file.source?.id === "string" && /^[a-z0-9][a-z0-9-]{0,40}$/.test(file.source.id) ? file.source.id : packId;
  const entries: VoiceLibraryEntry[] = [];
  const skipped: string[] = [];
  for (const row of file.voices) {
    if (!row || typeof row !== "object" || !("clip" in row)) continue; // a row with no clip is not browsable (a Stack voice list, say)
    const parsed = EntrySchema.safeParse(row);
    if (!parsed.success) {
      const rowId = typeof (row as { id?: unknown }).id === "string" ? (row as { id: string }).id : "(no id)";
      skipped.push(rowId);
      console.error(`[voice] ${packId}: skipped ${rowId}: not a library entry (${parsed.error.issues[0]?.message})`);
      continue;
    }
    const entry = parsed.data;
    if (!entry.id.startsWith(`${sourceId}/`) || !entry.clip.address) { skipped.push(entry.id); console.error(`[voice] ${packId}: skipped ${entry.id}: it is not under ${sourceId}/ or has no clip`); continue; }
    entries.push(entry);
  }
  return { sourceId, entries, skipped };
}

/** The clip file for an entry, or null when its address is not a plain file inside the package folder. */
function clipFile(dir: string, address: string): string | null {
  if (isAbsolute(address) || address.split("/").some((part) => part === ".." || part === "" || part.startsWith("."))) return null;
  try {
    const root = realpathSync(dir);
    const real = realpathSync(resolve(root, address));
    return real.startsWith(root + sep) ? real : null;
  } catch { return null; }
}

/** The smoke check of an installed voice pack (lib/smoke.ts): it has voices.json and clips, no recipe, so the recipe loader
 * does not apply. It fails when the pack lists nothing or a listed clip file is missing; a row the library cannot list
 * (a bad id, say) is named in the message but is not a failure, because the rest of the pack still works. */
export function verifyVoicePack(packId: string, dir: string): { ok: boolean; message: string } {
  const found = packEntries(packId, dir);
  if (!found) return { ok: false, message: "This voice pack has no readable voices.json. Reinstall the pack from the store." };
  const missing = found.entries.filter((e) => !clipFile(dir, e.clip.address!)).map((e) => e.id);
  if (missing.length > 0) {
    const shown = missing.slice(0, 3).join(", ");
    return { ok: false, message: `${missing.length} voice clip${missing.length === 1 ? " is" : "s are"} missing from the installed pack (${shown}${missing.length > 3 ? ", and more" : ""}). Reinstall the pack from the store.` };
  }
  if (found.entries.length === 0) return { ok: false, message: "This voice pack lists no voices. Reinstall the pack from the store." };
  const n = found.entries.length;
  const skipped = found.skipped.length > 0 ? `; ${found.skipped.length} not listed because their ids are not valid (${found.skipped.slice(0, 5).join(", ")})` : "";
  return { ok: true, message: `${n} voice clip${n === 1 ? "" : "s"} verified${skipped}` };
}

export function packVoiceSources(deps: PackDeps = defaultDeps): VoiceSource[] {
  const sources: VoiceSource[] = [];
  for (const packId of deps.ids()) {
    const dir = deps.dir(packId);
    if (!existsSync(join(dir, "voices.json"))) continue;
    const found = packEntries(packId, dir);
    if (!found || found.entries.length === 0) continue;
    sources.push({
      id: found.sourceId,
      async list() { return packEntries(packId, deps.dir(packId))?.entries ?? []; },
      async clip(id) {
        const entry = (packEntries(packId, deps.dir(packId))?.entries ?? []).find((e) => e.id === id);
        if (!entry) return null;
        const file = clipFile(deps.dir(packId), entry.clip.address!);
        if (!file) throw new VoiceSourceError(404, "That voice's clip is missing from the installed package. Reinstall the package.");
        const bytes = new Uint8Array(readFileSync(file));
        return { bytes, mediaType: MEDIA_BY_ENDING[file.slice(file.lastIndexOf(".") + 1).toLowerCase()] ?? entry.clip.media_type } satisfies VoiceClip;
      },
    });
  }
  return sources;
}
