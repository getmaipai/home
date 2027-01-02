// Home's own hybrid logical clock instance, node-stamped with this
// install's device id. The clock algorithm itself lives in
// @maipai/core/src/hlc now (core-v0.1.0); everything below this line is
// Home's own: which tables carry an hlc column, and reseeding from the
// database at boot.
import { getDeviceId6 } from "@/lib/deviceId";
import { sqlite } from "@/db";
import { compareHlc, createHlcClock } from "@maipai/core/src/hlc";

// getDeviceId6() caches internally after its first real read/write, so
// reading it once here (module load) rather than per nextHlc() call
// changes nothing observable - the id never changes within a process.
const clock = createHlcClock(getDeviceId6());

export const nextHlc = clock.next;
export const seedHlc = clock.seed;
export const __resetHlcForTests = clock.__resetForTests;
export { compareHlc };

// Every table that stamps hlc via nextHlc() - kept here, not scattered
// across each table's own module, so this list can never silently miss
// a table the way an earlier settings.ts-only seeding did. Exported so
// tests/hlc.test.ts can walk db/schema.ts (getTableColumns() against
// every exported table) and assert this list exactly matches every real
// hlc-bearing table - a table added later that also carries an hlc
// column and isn't added here fails that test instead of silently
// repeating this exact bug.
export const HLC_BEARING_TABLES = [
  "people",
  "price_watches",
  "money_budgets",
  "money_expenses",
  "plates",
  "unattended_usage",
  "errands",
  "added_models",
  "lora_people",
  "api_keys",
  "git_connections",
  "coding_sessions",
  "coding_credentials",
  "coding_usage",
  "coding_limit_readings",
  "coding_outside_offs",
  "coding_computers",
  "computer_access",
  "coding_messages",
  "coding_events",
  "coding_project_notes",
  "memory_records",
  "memory_embeddings",
  "episodes",
  "episode_embeddings",
  "settings_values",
  "conversations",
  "chat_folders",
  "conversation_turns",
  "conversation_turn_parts",
  "issues",
  "podcast_transcripts",
  "transcripts",
  "transcript_revisions",
  "thing_memory",
  "caption_tracks",
  "care_cards",
  "integrations",
  "scheduled_tasks",
  "linked_accounts",
  "mail_local_rules",
  "guided_sessions",
  "task_grants",
  "task_grant_uses",
  "errand_grants",
  "trackers",
  "tracker_rows",
  "tracker_ticks",
  "coding_projects",
  "coding_worktrees",
  "coding_helpers",
  "coding_outside_sends",
  "coding_sandbox_ends",
  "coding_pull_requests",
  "goals",
  "goal_reviews",
  "inferred_likes",
  "status_events",
  "status_notes",
  "maintenance_windows",
  "devices",
  "diary_entries",
  "entities",
  "relationships",
  "grants",
  "routing_embeddings",
  "lists",
  "alarms",
  "open_questions",
  "reply_constraints",
  "reply_feedback",
  "attachments",
  "artifacts",
  "projects",
  "feeds",
  "shares",
  "biometric_prints",
  "robot_offers",
  "picture_jobs",
  "video_jobs",
  "video_favorites",
  "video_account_sync",
  "service_walls",
  "podcast_show_rates",
  "creations",
  "adult_mark_log",
  "quick_timers",
  "world_places",
  "place_views",
  "place_landmarks",
  "robot_addressed_decisions",
  "music_album_covers",
  "music_artist_profiles",
  "music_jobs",
  "music_lyric_translations",
  "music_song_facts",
  "music_dj_lines",
  "song_styles",
  "made_artists",
  "made_albums",
  "made_revisions",
  "media_sources",
  "media_items",
  "media_progress",
  "media_collections",
  "media_productions",
  "production_documents",
  "media_subjects",
  "saved_templates",
  "news_interests",
  "news_saves",
  "reference_saves",
  "news_reads",
  "news_story_summaries",
  "news_search_recents",
  "settings_changes",
] as const;

/** Seeds from every hlc already on disk, across every table that stamps
 * one - called once at boot (index.ts), before any write can happen.
 * Every row, not a SQL MAX(hlc): hlc sorts lexicographically as TEXT
 * ("999:0:abc" > "1000:0:abc" as strings, despite 1000 being the later
 * wall_ms), so only seedHlc()'s own numeric-aware comparison can find
 * the real highest one. */
export function seedHlcFromDatabase(): void {
  // Every row, not a SQL-side reduction to one per table: genuinely
  // O(total rows), but a one-time boot cost, not a per-request one, and
  // each row is just a string split plus a numeric comparison.
  for (const table of HLC_BEARING_TABLES) {
    const rows = sqlite.query(`SELECT hlc FROM ${table}`).all() as { hlc: string }[];
    for (const row of rows) seedHlc(row.hlc);
  }
}
