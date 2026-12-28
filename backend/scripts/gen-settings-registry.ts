// Regenerates commons/spec/settings/keys.json from declarations
// (spec/settings/README.md: "not a placeholder to fill in by hand").
// Today's only source is core's own CORE_SETTINGS_KEYS; a package's
// manifest config[] becomes a second source once the package host (4.9)
// and catalog exist, at which point this script grows a step that scans
// installed package manifests too, still writing the same one file.
// Writes to the sibling getmaipai/commons checkout directly (spec-v0.1.0
// moved the registry out of this repo), never through the installed
// @maipai/spec package - that's a file: snapshot in node_modules, not a
// live link back to the source.
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CORE_SETTINGS_KEYS } from "../src/settings/coreKeys.js";
import { AI_SETTINGS_KEYS } from "../src/settings/aiKeys.js";
import { VOICE_SETTINGS_KEYS } from "../src/settings/voiceKeys.js";
import { BACKUP_SETTINGS_KEYS } from "../src/settings/backupKeys.js";
import { PERSONA_SETTINGS_KEYS } from "../src/settings/personaKeys.js";
import { HOME_ASSISTANT_SETTINGS_KEYS } from "../src/settings/homeAssistantKeys.js";
import { SEARCH_SETTINGS_KEYS } from "../src/settings/searchKeys.js";
import { NOTIFICATION_SETTINGS_KEYS } from "../src/settings/notificationKeys.js";
import { UI_SETTINGS_KEYS } from "../src/settings/uiKeys.js";
import { MEDIA_SETTINGS_KEYS } from "../src/settings/mediaKeys.js";
import { ALLOWANCE_SETTINGS_KEYS } from "../src/settings/allowanceKeys.js";
import { STORAGE_SETTINGS_KEYS } from "../src/settings/storageKeys.js";
import { REFERENCE_SETTINGS_KEYS } from "../src/settings/referenceKeys.js";
import { PICTURE_SETTINGS_KEYS } from "../src/settings/pictureKeys.js";
import { VIDEO_SETTINGS_KEYS } from "../src/settings/videoKeys.js";
import { MUSIC_SETTINGS_KEYS } from "../src/settings/musicKeys.js";
import { PODCAST_SEGMENT_SETTINGS_KEYS } from "../src/settings/podcastSegmentsKeys.js";
import { NEWS_SETTINGS_KEYS } from "../src/settings/newsKeys.js";
import { SECURITY_SETTINGS_KEYS } from "../src/settings/securityKeys.js";
import { WAKEWORD_SETTINGS_KEYS } from "../src/settings/wakewordKeys.js";
import { ROBOT_SETTINGS_KEYS } from "../src/settings/robotSettingsKeys.js";
import { ALARM_SETTINGS_KEYS } from "../src/settings/alarmKeys.js";
import { ACCESS_SETTINGS_KEYS } from "../src/settings/accessKeys.js";
import { CONTENT_SETTINGS_KEYS, CONTENT_POLICY_SETTINGS_KEYS } from "../src/settings/contentKeys.js";
import { PLAIN_RULES_SETTINGS_KEYS } from "../src/settings/plainRulesKeys.js";
import { MAIL_SEND_SETTINGS_KEYS } from "../src/settings/mailSendKeys.js";

// DEPS-SELFHEAL-01: the output goes only where the caller says (MAIPAI_COMMONS_DIR: a commons worktree being edited, or a scratch
// copy a check compares). With no variable it used to fall back to the shared ../commons checkout, which every session reads, and
// a landing or a stray run left that checkout dirty (2026-11-02). Now the fallback is a private temp directory.
const SHARED_DIR = process.env.MAIPAI_COMMONS_DIR ?? mkdtempSync(join(tmpdir(), "maipai-settings-"));
const outPath = join(SHARED_DIR, "spec", "settings", "keys.json");
mkdirSync(join(SHARED_DIR, "spec", "settings"), { recursive: true });

const sorted = [
  ...CORE_SETTINGS_KEYS,
  ...AI_SETTINGS_KEYS,
  ...VOICE_SETTINGS_KEYS,
  ...BACKUP_SETTINGS_KEYS,
  ...PERSONA_SETTINGS_KEYS,
  ...HOME_ASSISTANT_SETTINGS_KEYS,
  ...SEARCH_SETTINGS_KEYS,
  ...NOTIFICATION_SETTINGS_KEYS,
  ...UI_SETTINGS_KEYS,
  ...ALLOWANCE_SETTINGS_KEYS,
  ...MEDIA_SETTINGS_KEYS,
  ...STORAGE_SETTINGS_KEYS,
  ...REFERENCE_SETTINGS_KEYS,
  ...PICTURE_SETTINGS_KEYS,
  ...VIDEO_SETTINGS_KEYS,
  ...MUSIC_SETTINGS_KEYS,
  ...PODCAST_SEGMENT_SETTINGS_KEYS,
  ...NEWS_SETTINGS_KEYS,
  ...SECURITY_SETTINGS_KEYS,
  ...WAKEWORD_SETTINGS_KEYS,
  ...ROBOT_SETTINGS_KEYS,
  ...ALARM_SETTINGS_KEYS,
  ...ACCESS_SETTINGS_KEYS,
  ...CONTENT_SETTINGS_KEYS,
  ...CONTENT_POLICY_SETTINGS_KEYS,
  ...PLAIN_RULES_SETTINGS_KEYS,
  ...MAIL_SEND_SETTINGS_KEYS,
].sort((a, b) => a.key.localeCompare(b.key));
writeFileSync(outPath, JSON.stringify(sorted, null, 2) + "\n");
console.log(`Wrote ${sorted.length} settings key(s) to ${outPath}`);
