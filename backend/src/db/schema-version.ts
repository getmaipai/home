import type { Database } from "bun:sqlite";

// docs/ENGINEERING.md > Data safety: schema versions. Bump this in the same
// commit as any add/remove/rename of a persisted table or column, even when
// no migration needs to run. A rollback (re-pointing to the previous
// release, see docs/UPDATES.md) that opened a database a newer version had
// already written to would silently corrupt or drop data; refusing to open
// a too-new database is what makes the rollback safe.
// ACTION-UNDO-01: change_journal table
// MAIL-ANALYZE-06: mail_local_rules table
// CODE-COMPUTER-01: coding_computers table and coding_sessions.computer_folder
// PC-GRANTS-01: computer_access; coding_computers paired_by_person_id, ceiling, offered_folders, hub_host
// PC-GRANTS-01: computer_audit and its append-only triggers
// PERCEPT-19: thing_memory table
// DEV-06: unattended_usage, the per-person daily record for background work.
// PERCEPT-62: thing_memory.companion_id and biometric_prints.companion_id
// MEM-05: memory_judge_forgets table
// CODE-02: coding_sessions.tests
// MEM-01: memory_records.evidence
// CODE-12: mcp_connectors table with tool pins
// CODE-13: coding_sessions unattended cycle history
// CODE-07: conversations.coding_session_id (one attached coding workspace per chat)
// MOOD-01: device_states.mood (the care mood a robot last reported)
// CODE-14: coding_sessions.ledger
// HOME-08: note_proposals.proposer_turn_id, summary, decided_at (the notes review queue)
// MEM-07: memory_forgotten_facts table
// MEM-05: memory_judge_forgets.saved_at and kind
// MEM-03: memory_review_items table
// MEM-03: memory_review_items.replaces_id
// CHAT-22: reply_feedback.flag_kinds
// HOME-07: guided_sessions table
// AUTO-04: scheduled_tasks.always_notify, last_result_hash, last_result_text, last_run_at, last_outcome
// TASK-10: personal_watches title, what_to_check, every_hours, daily_cap, paused_at
// ROBOT-HIST-01: robot_status_history table
// TASK-05: task_grants and task_grant_uses tables
// HOME-11: trackers and tracker_rows tables
// ROBOT-PULSE-01: robot_status_history posture, docked, signal, power_critical, reason; robot_status_daily table
// PROACTIVE-01: spoken_alerts table
// PROACT-03: proactive_items table (one record of what a robot said first); spoken_alerts folded into it and dropped
// COMP-03: companion_id on scheduled tasks, errands and watches
// HOME-02: household errands (errands.household and the household_errands table)
// HOME-09: goals and goal_reviews tables
// HOME-03: errand_grants table (what a person lets one free-form errand do on the house)
// CODE-08: conversation_turn_parts table (lossless copy of a coding message, DDL only)
// HOME-01: conversations.helper (the one helper thread an adult has) and its partial unique index
// ROBOT-SSH-01: robot_password_reveals table (audit of password reveals)
// PM-L2: inferred_likes table (rule I22)
// CL-FOUNDATION: fact_type, belief_status, origin, cardinality, derived_from, blocked_until on memory_records
// TRACKER-TICK: tracker_ticks table (who ticked a tracker check, and when; append-only)
// CODE-PROJECT-01: coding_projects and coding_worktrees tables (a folder or repository Home owns, and one session's own worktree of it)
// P2-T6: coding_credentials and coding_usage tables (per-person Code accounts)
// P2-T3: coding_sessions.worker, worker_model, effort; coding_sandbox_ends
// P2-T8: coding_sessions.parent_session_id, parent_kind; coding_helpers (a worker's own helper as a summary row)
// P2 admin: coding_outside_sends (counts of what was sent to an outside agent; the admin audit)
// CARE-CARD-01: care_cards, the emergency and allergy card of a person or pet
// ROUTINE-SKILL-01: skill_id on scheduled_tasks
// MONEY-01: money_budgets and money_expenses tables
// CODE-08: coding_change_journal (written by triggers on coding_messages) and coding_commands (command ids)
// PREP-29: coding_sessions.plan
// Plan F5: devices.reported_capabilities
// Plan F6: device_commands expiry
// Plan P58: diary_entries
// CODE-PR-04: coding_pull_requests table (the one stored pull request, copied from coding_sessions.pull_request; the column stays, unwritten)
// YT-SYNC-01 and SERVICE-WALL-02 landed together: video_account_* tables and service_walls
// YTUI-19: media_collections.description
// coding_limit_readings: the last usage-limit reading per person and coding program, so the sidebar bars survive a restart
export const CURRENT_SCHEMA_VERSION = 262;

export class SchemaTooNewError extends Error {
  constructor(
    public readonly dbVersion: number,
    public readonly appVersion: number,
  ) {
    super(
      `Database schema version ${dbVersion} is newer than this build understands ` +
        `(${appVersion}). Refusing to open it: install the matching release ` +
        `instead of running an older one against this data directory.`,
    );
    this.name = "SchemaTooNewError";
  }
}

// SQLite's own `user_version` pragma holds the stamp: no extra table, no
// query needed before the schema itself exists on a brand new file.
export function checkSchemaVersion(sqlite: Database): void {
  const row = sqlite.query("PRAGMA user_version").get() as
    | { user_version: number }
    | undefined;
  const dbVersion = row?.user_version ?? 0;
  if (dbVersion > CURRENT_SCHEMA_VERSION) {
    throw new SchemaTooNewError(dbVersion, CURRENT_SCHEMA_VERSION);
  }
}

export function stampSchemaVersion(sqlite: Database): void {
  sqlite.exec(`PRAGMA user_version = ${CURRENT_SCHEMA_VERSION}`);
}
