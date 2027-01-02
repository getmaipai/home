// MEDIA-KID-01: one daily limit, allowance.media.daily_minutes (allowanceKeys.ts).
import { SettingsKey } from "@maipai/spec/gen/ts/settings-key.js";
export const MEDIA_ALLOWLIST_KEY = "media.allowlist_only";
export const MEDIA_AUDIO_EXEMPT_KEY = "media.budget.exempt_bedtime_audio";
export const YOUTUBE_TITLES_KEY = "youtube.titles.enabled";
export const YOUTUBE_EXPORT_FOLDER_KEY = "youtube.export.folder";
export const YOUTUBE_EXPORT_KEEP_LATEST_KEY = "youtube.export.keep_latest";
export const YOUTUBE_EXPORT_REMOVE_WATCHED_KEY = "youtube.export.remove_watched";
export const YOUTUBE_TRANSCRIBE_KEY = "youtube.transcribe_saved";
const YOUTUBE_COPY: Record<string, { label: string; help: string; does: string; does_child: string }> = {
  hidden_channels: { label: "Hidden YouTube channels", help: "Hide videos from the channels listed here. Use a channel name or channel ID, one per line.", does: "Hides videos from the channels in this list.", does_child: "Hides videos from the channels in this list." },
  hidden_keywords: { label: "Hidden YouTube words", help: "Hide videos whose title, channel or description contains these words or phrases, one per line.", does: "Hides videos containing these words or phrases.", does_child: "Hides videos containing these words or phrases." },
  autoplay: { label: "Autoplay YouTube videos", help: "Automatically start the next suggested video after playback.", does: "Starts the next suggested video automatically.", does_child: "Starts the next approved video automatically." },
  shorts: { label: "Show YouTube Shorts", help: "Include short videos in YouTube lists and playback.", does: "Includes short videos in YouTube lists.", does_child: "Includes short videos from approved channels." },
  suggestions: { label: "YouTube suggestions", help: "Show suggested videos alongside YouTube playback.", does: "Shows suggested videos.", does_child: "Shows suggestions from approved channels." },
};
export const MEDIA_SETTINGS_KEYS: SettingsKey[] = [
  SettingsKey.parse({ key: "video.family_in_feed", scope: "household", selector: "boolean", default: true, label: "Show home videos in the Video feed", help: "Include the household's own videos and the ones made at home in the Video home page.", copy: { does: "Lists your own clips beside everything else when you open Video.", does_child: "Lists the family's clips beside everything else when you open Video." }, level: "expert", lives_in: "media.youtube", honoured_by: ["home"] }),
  SettingsKey.parse({ key: "youtube.hide_altered_for_minors", scope: "household", selector: "boolean", default: true, label: "Hide AI-altered videos from children and teens", help: "Videos marked as altered or synthetic stay out of their lists. A video Home cannot check does not play for them.", copy: { does: "Leaves synthetic media out of lists, and refuses playback when Home cannot tell." }, level: "basic", lives_in: "household.youtube", honoured_by: ["home"] }),
  SettingsKey.parse({ key: YOUTUBE_TRANSCRIBE_KEY, scope: "household", selector: "boolean", default: false, label: "Transcribe saved videos", help: "Write a local transcript of each video Home saves from a follow.", copy: { does: "Turns the speech in kept clips into text on this computer." }, level: "expert", lives_in: "media.youtube", honoured_by: ["home"] }),
  SettingsKey.parse({ key: YOUTUBE_EXPORT_FOLDER_KEY, scope: "household", selector: "text", default: "", label: "YouTube export folder", help: "An existing folder for saved YouTube videos and TV metadata. Empty turns export off.", copy: { does: "Copies kept clips into a local TV library." }, level: "expert", lives_in: "media.youtube", honoured_by: ["home"] }),
  SettingsKey.parse({ key: YOUTUBE_EXPORT_KEEP_LATEST_KEY, scope: "household", selector: "number", default: 0, label: "Keep latest YouTube videos", help: "Keep only this many recent videos per followed show. Zero keeps all videos.", copy: { does: "Limits exported YouTube videos per followed show." }, level: "expert", lives_in: "media.youtube", honoured_by: ["home"] }),
  SettingsKey.parse({ key: YOUTUBE_EXPORT_REMOVE_WATCHED_KEY, scope: "household", selector: "boolean", default: false, label: "Remove watched YouTube videos", help: "Remove videos from the export after the follow owner finishes them.", copy: { does: "Takes finished clips out of the TV library copy." }, level: "expert", lives_in: "media.youtube", honoured_by: ["home"] }),
  SettingsKey.parse({
    key: YOUTUBE_TITLES_KEY, scope: "household", selector: "boolean", default: false,
    label: "Rewrite YouTube titles", help: "Use the local model to offer clearer video titles and remove link spam from descriptions.",
    copy: { does: "Offers clearer names and descriptions without link spam." },
    level: "expert", lives_in: "media.youtube", honoured_by: ["home"],
  }),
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
