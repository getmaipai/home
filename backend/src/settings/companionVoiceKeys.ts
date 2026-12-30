// SPEECH-STYLE-01: both per-companion key families (`companion.voice.<id>`, `companion.speech_rate.<id>`) are declared in the commons spec
// (settings/key-families.json); this file only fills them in for each installed companion.
// COMPANION-04-lite (owner's ruling, 2026-10-21, docs/design/dynamic-companions-2026-10-21.md): a companion's default voice is a household
// setting, one key per installed companion, because a voice made at home has an id that differs on every hub and a package cannot name it.
// Same voice values as `tts.home_voice`, so the existing voice validation applies. They ride in Home's registry until a commons spec tag
// carries a key family (COMPANION-VOICE-SPEC in the backlog).
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { SettingsKey } from "@maipai/spec/gen/ts/settings-key.js";
import { companionKeyFamilies, companionSettingKey } from "@maipai/spec/voice/ts/speechSounds.js";
import { dataDir, PACKAGES_DIR } from "@/lib/paths";

export const COMPANION_VOICE_PREFIX = "companion.voice.";
export const COMPANION_SPEECH_RATE_PREFIX = "companion.speech_rate.";
export const COMPANION_LANGUAGE_PREFIX = "companion.language.";

/** The settings key that holds one companion's voice. Setting keys cannot hold a hyphen, so `lively-child` becomes `lively_child`. */
export function companionVoiceKey(companionId: string): string {
  return COMPANION_VOICE_PREFIX + companionId.replace(/-/g, "_");
}

/** The settings key that holds a person's reply language for one companion (PREP-24): `auto`, or a tag from lib/replyLanguages.ts. */
export function companionLanguageKey(companionId: string): string {
  return COMPANION_LANGUAGE_PREFIX + companionId.replace(/-/g, "_");
}

/** The settings key that holds one companion's speech rate (default, none, sparse, light, natural, lively). */
export function companionSpeechRateKey(companionId: string): string {
  return COMPANION_SPEECH_RATE_PREFIX + companionId.replace(/-/g, "_");
}

export function companionVoiceSettingsKeys(): SettingsKey[] {
  const bundled = existsSync(PACKAGES_DIR) ? readdirSync(PACKAGES_DIR).sort() : [];
  const householdDir = join(process.env.MAIPAI_DATA_DIR || dataDir, "companions");
  const household = existsSync(householdDir) ? readdirSync(householdDir, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name) : [];
  const ids = [...new Set([...bundled, ...household])].sort();
  return ids.flatMap((id) => {
    const path = join(PACKAGES_DIR, id, "manifest.json");
    const householdPath = join(householdDir, id, "manifest.json");
    const linkPath = join(householdDir, id, "link.json");
    const manifestPath = existsSync(path) ? path : householdPath;
    let name: string | undefined;
    if (!existsSync(manifestPath) && existsSync(linkPath)) {
      // LINK-01: a person's companion is a link to a synth; its keys are declared with the name it shows (its own, else the synth's).
      try {
        const link = JSON.parse(readFileSync(linkPath, "utf-8")) as { synth_id?: string; overrides?: { persona?: { display_name?: string } } };
        const baseBundled = join(PACKAGES_DIR, link.synth_id ?? "", "manifest.json"), baseHousehold = join(householdDir, link.synth_id ?? "", "manifest.json");
        const baseFile = existsSync(baseBundled) ? baseBundled : baseHousehold;
        const baseName = existsSync(baseFile) ? (JSON.parse(readFileSync(baseFile, "utf-8")) as { companion?: { display_name?: string } }).companion?.display_name : undefined;
        name = link.overrides?.persona?.display_name ?? baseName;
      } catch { return []; }
      if (!name) return [];
    } else {
      if (!existsSync(manifestPath)) return [];
      const manifest = JSON.parse(readFileSync(manifestPath, "utf-8")) as { kind?: string; companion?: { display_name?: string } };
      if (manifest.kind !== "companion" || !manifest.companion?.display_name) return [];
      name = manifest.companion.display_name;
    }
    return companionKeyFamilies().map((family) => SettingsKey.parse(companionSettingKey(family.family, id, name)));
  });
}
