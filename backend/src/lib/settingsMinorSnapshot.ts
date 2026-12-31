// APP-SET-02: what a child or a teen could see in Settings before the
// per-app settings areas (the old Me tab, 2026-10-06). A settings area never
// shows a minor more than this, however a key is later placed in a card
// (architect condition C-G3: "a child or teen sees no more than before").
// An adult, admin or owner is not limited by it.
//
// Relative imports only: the frontend reads this file through wire.ts, the
// same way it reads the role helpers, so the page and the server's global
// search share one definition (principle 4).

const OUTSIDE_CHANNEL_EVENTS = [
  "approvals.requested", "backups.target_failing", "browser.needs_you", "coding.needs_you", "coding.session_done", "coding.session_failed", "coding.workspace_expiring", "engines.problem", "engines.update_applied", "engines.update_available",
  "engines.update_failed", "file.shared_with_household", "file.shared_with_you", "memory.judge_failed", "memory.updated",
  "model.download_failed", "model.download_ready", "person.band_changed", "repairs.new", "updates.available",
  "remind.due", "alarm.due", "timer.done",
];

/** The ease of use keys (EASE-OF-USE-01c). Comfort, not protection: a child and a teen change
 * their own, unless an admin has locked one, so they are shown here on purpose. */
export const EASE_SETTING_KEYS: readonly string[] = [
  "ease.preset", "ease.text_size", "ease.spacing", "ease.targets", "ease.motion", "ease.contrast",
  "ease.simple_mode", "ease.read_aloud", "ease.word_help", "ease.explainers", "ease.reading_level",
];

/** ALARM-06: a person's own alarm sound, volume and snooze. Comfort keys, shown to a child and a teen, but not
 * `self_service` ease keys (that flag is the ease:* keys' own, EASE-OF-USE-01c). */
export const ALARM_SETTING_KEYS: readonly string[] = ["alarms.sound", "alarms.volume", "alarms.snooze_minutes"];

/** The person-scope keys a child saw: personality, safe search, voice, the
 * alert switch and muted senders, quiet hours, Telegram, appearance, the
 * enrollment-sounds switch and (since EASE-OF-USE-01c) the ease of use keys. */
export const CHILD_VISIBLE_SETTING_KEYS: readonly string[] = [
  "persona.active_id",
  "search.safe_search",
  "tts.voice_id",
  "notifications.browser.enabled",
  "notifications.file_shared.muted_senders",
  "mail.muted_threads",
  "person.quiet_hours.from",
  "person.quiet_hours.to",
  "notifications.telegram.chat_id",
  ...OUTSIDE_CHANNEL_EVENTS.map((event) => `notifications.${event}.telegram`),
  "notifications.bark.device_key", "notifications.bark.encryption_key",
  ...["remind.due", "alarm.due", "timer.done"].map((event) => `notifications.${event}.bark`),
  "ui.appearance",
  "ui.look",
  "ui.rail_expanded",
  "ui.show_turn_stats",
  "ui.enrollment_sounds",
  ...EASE_SETTING_KEYS,
  ...ALARM_SETTING_KEYS,
  // The terminal switch is a guardian's to set; a child or teen with the Coding grant sees it read-only (the hub marks it held, and refuses their write).
  "coding.person.terminal",
  // FAMILY-CAL-01: a minor's own opt-in. The hub lists it only where the household setting admits them.
  "calendar.share_free_busy",
];

/** A teen saw everything a child did, plus the chat photo switch (a child's
 * is a parent's to set). */
export const TEEN_VISIBLE_SETTING_KEYS: readonly string[] = [...CHILD_VISIBLE_SETTING_KEYS, "chat.photo_uploads", "chat.pick_up_threads", "brief.teen.enabled"];

/** The keys a viewer of this band may be shown, or `undefined` for an adult
 * band, which has no such limit. */
export function minorVisibleSettingKeys(band: "child" | "teen" | "adult"): ReadonlySet<string> | undefined {
  if (band === "child") return new Set(CHILD_VISIBLE_SETTING_KEYS);
  if (band === "teen") return new Set(TEEN_VISIBLE_SETTING_KEYS);
  return undefined;
}
