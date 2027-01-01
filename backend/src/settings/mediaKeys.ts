// MEDIA-KID-01: one daily limit, allowance.media.daily_minutes (allowanceKeys.ts).
import { SettingsKey } from "@maipai/spec/gen/ts/settings-key.js";
export const MEDIA_ALLOWLIST_KEY = "media.allowlist_only";
export const MEDIA_AUDIO_EXEMPT_KEY = "media.budget.exempt_bedtime_audio";
export const MEDIA_SETTINGS_KEYS: SettingsKey[] = [
  SettingsKey.parse({
    key: "youtube.max_height", scope: "household", selector: "select", range: { options: ["360", "480", "720", "1080", "1440", "2160"] }, default: "1080",
    label: "YouTube picture quality", help: "Sets the highest picture quality Home may use for YouTube.",
    copy: { does: "Keeps every video at or below the height you pick.", options: { "360": "Small screens and slow networks.", "480": "Standard picture.", "720": "High definition.", "1080": "Full high definition.", "1440": "Sharper, and this computer converts it.", "2160": "4K, and this computer converts it." } },
    level: "basic", lives_in: "household.youtube", honoured_by: ["home"],
  }),
  SettingsKey.parse({
    key: MEDIA_ALLOWLIST_KEY, scope: "person", selector: "boolean", default: false,
    label: "Approved media only", help: "Shows the home library and sources picked for you.",
    copy: { does: "Shows the home library and sources picked for you.", does_child: "Shows the home library and channels a grown-up picked for you." },
    control: { child: "guardian", teen: "guardian", adult: "self" },
    band_default: { child: true, teen: false, adult: false },
    merge: "override", layers: ["band", "person"],
    level: "basic", lives_in: "person.allowance", honoured_by: ["home"],
  }),
  SettingsKey.parse({
    key: MEDIA_AUDIO_EXEMPT_KEY, scope: "household", selector: "boolean", default: false,
    label: "Audio outside screen time",
    help: "Music and audiobooks do not use the daily media minutes when this is on.",
    copy: { does: "Leaves music and audiobooks out of the daily media minutes." },
    // Expert: spec-v0.1.174 places it in the household Developer tools card "Media minutes".
    level: "expert", lives_in: "media.budget", honoured_by: ["home"],
  }),
];
