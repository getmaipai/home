// MEDIA-KID-01: one daily limit, allowance.media.daily_minutes (allowanceKeys.ts).
import { SettingsKey } from "@maipai/spec/gen/ts/settings-key.js";
export const MEDIA_ALLOWLIST_KEY = "media.allowlist_only";
export const MEDIA_AUDIO_EXEMPT_KEY = "media.budget.exempt_bedtime_audio";
const YOUTUBE_COPY: Record<string, { label: string; help: string; does: string; does_child: string }> = {
  hidden_channels: { label: "Hidden YouTube channels", help: "Hide videos from the channels listed here. Use a channel name or channel ID, one per line.", does: "Hides videos from the channels in this list.", does_child: "Hides videos from the channels in this list." },
  hidden_keywords: { label: "Hidden YouTube words", help: "Hide videos whose title, channel or description contains these words or phrases, one per line.", does: "Hides videos containing these words or phrases.", does_child: "Hides videos containing these words or phrases." },
  autoplay: { label: "Autoplay YouTube videos", help: "Automatically start the next suggested video after playback.", does: "Starts the next suggested video automatically.", does_child: "Starts the next approved video automatically." },
  shorts: { label: "Show YouTube Shorts", help: "Include short videos in YouTube lists and playback.", does: "Includes short videos in YouTube lists.", does_child: "Includes short videos from approved channels." },
  suggestions: { label: "YouTube suggestions", help: "Show suggested videos alongside YouTube playback.", does: "Shows suggested videos.", does_child: "Shows suggestions from approved channels." },
};
const youtubePerson = (key: string, selector: "boolean" | "text", value: boolean | string, child: boolean | string, teen: boolean | string, adult: boolean | string) => SettingsKey.parse({
  key: `youtube.${key}`, scope: "person", selector, default: value,
  label: YOUTUBE_COPY[key]!.label, help: YOUTUBE_COPY[key]!.help,
  copy: { does: YOUTUBE_COPY[key]!.does, does_child: YOUTUBE_COPY[key]!.does_child },
  control: { child: "guardian", teen: "guardian", adult: "self" }, band_default: { child, teen, adult }, merge: "override", layers: ["band", "person"],
  level: "basic", lives_in: "media.budget", honoured_by: ["home"],
});
export const MEDIA_SETTINGS_KEYS: SettingsKey[] = [
  youtubePerson("hidden_channels", "text", "", "", "", ""),
  youtubePerson("hidden_keywords", "text", "", "", "", ""),
  youtubePerson("autoplay", "boolean", false, false, true, true),
  youtubePerson("shorts", "boolean", true, false, true, true),
  youtubePerson("suggestions", "boolean", true, false, true, true),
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
