import { sqliteTable, text, integer, real, blob, primaryKey, index, uniqueIndex, check } from "drizzle-orm/sqlite-core";
import { sql } from "drizzle-orm";
import type { SessionSignInSource } from "@maipai/spec/gen/ts/session-sign-in-source.js";
import type { RobotState as RobotStateFrame } from "@maipai/spec/gen/ts/robot-state.js";
import type { StatusComponent } from "@maipai/spec/gen/ts/status-component.js";

// Mirrors spec/schemas/person.schema.json (spec/gen/ts/person.ts is the
// validated shape; this is its storage). `role` and `source` are the
// schema's enums; sqlite has no enum type so they're stored as text and
// validated by the Zod schema before a write ever reaches here.
import type { MediaPresence } from "@maipai/spec/gen/ts/media-presence.js";
export const people = sqliteTable("people", {
  id: text("id").primaryKey(),
  displayName: text("display_name").notNull(),
  nickname: text("nickname"),
  // PEOPLE-PROFILE-01 (spec-v0.1.43): the profile page's own bio/accent -
  // person.schema.json's own field descriptions ("The line under the
  // person's name..."/"A named profile color accent."). Both nullable,
  // unset meaning exactly what the spec says (no line, no accent), never
  // an empty-string placeholder.
  bio: text("bio"),
  accent: text("accent"),
  birthdate: text("birthdate"),
  role: text("role").notNull(),
  avatarSeed: text("avatar_seed").notNull(),
  source: text("source").notNull(),
  localOnly: integer("local_only", { mode: "boolean" })
    .notNull()
    .default(false),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
  deletedAt: text("deleted_at"),
  // Step 10 (session-a-intelligence.md): "the portability half that lives
  // in your files" - person.schema.json's own hlc field, set from
  // lib/hlc.ts on every write (create, profile edit, role change, delete)
  // the same way memory_records/conversations already do.
  hlc: text("hlc").notNull(),
  // Step 7: disabled-but-present, distinct from deletedAt (a tombstone).
  enabled: integer("enabled", { mode: "boolean" }).notNull().default(true),
  // Step 7: meaningful only for role "guest" (lib/personShape.ts enforces
  // this, the same convention person.schema.json's own conditionals use).
  guestExpiresAt: text("guest_expires_at"),
  // MODE-GUEST-01: the controls chosen by an admin for a guest profile.
  // A null legacy value uses child controls until an admin chooses.
  controls: text("controls"),
  // Step 7: set once, never cleared - lib/personLifecycle.ts's
  // memorializePerson() is the only writer.
  memorializedAt: text("memorialized_at"),
});

export const plates = sqliteTable("plates", {
  id: text("id").primaryKey(), textHash: text("text_hash").notNull().unique(), textEncrypted: text("text_encrypted").notNull(),
  label: text("label"), ownerId: text("owner_id").references(() => people.id, { onDelete: "set null" }),
  kind: text("kind").notNull().default("unknown"), firstSeen: text("first_seen").notNull(), lastSeen: text("last_seen").notNull(),
  visits: integer("visits").notNull().default(1), provenance: text("provenance").notNull(), createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(), deletedAt: text("deleted_at"), hlc: text("hlc").notNull(),
}, (t) => [uniqueIndex("plates_text_hash_unique").on(t.textHash)]);

export const cameraAlertRules = sqliteTable("camera_alert_rules", {
  id: text("id").primaryKey(),
  rule: text("rule", { mode: "json" }).notNull(),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
});

// A person's sign-in secret (PIN or password, same hashing either way, see
// lib/secret.ts). Separate from `people` so the profile picker's public
// listing query never has to project a hash column out by hand. Not every
// person has one: 4.1 says a PIN-free profile is allowed for a non-admin
// role (the household picker), so this is 0-or-1 rows per person, not
// 1-to-1.
// secretHash is nullable as of step 6: a person can be passkey-only (4.1,
// "the owner with a passkey or password") with no PIN/password at all,
// but the shared failedAttempts/lockedUntil lockout counter below still
// needs a row to live on for their passkey ceremonies - see
// lib/credentialLockout.ts's own header for why this one row is shared
// across every credential type rather than one lockout table per type.
export const personCredentials = sqliteTable("person_credentials", {
  personId: text("person_id")
    .primaryKey()
    .references(() => people.id),
  secretHash: text("secret_hash"),
  // Non-secret length class of the PIN/password, so the sign-in screen
  // knows how many digits to expect and when (not) to auto-submit.
  // NULL = unknown (a row written before this column existed; set on the
  // next successful sign-in), 0 = a password / non-numeric secret,
  // 4..10 = an all-digit PIN of exactly that many digits.
  secretDigits: integer("secret_digits"),
  failedAttempts: integer("failed_attempts").notNull().default(0),
  lockedUntil: text("locked_until"),
  // ADULT-LOCK-02: the Adult lock's own counter and lockout, so a wrong code at an open adult page never locks the person out of signing in.
  adultFailedAttempts: integer("adult_failed_attempts").notNull().default(0),
  adultLockedUntil: text("adult_locked_until"),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
});

export const sessions = sqliteTable("sessions", {
  id: text("id").primaryKey(),
  personId: text("person_id")
    .notNull()
    .references(() => people.id),
  tokenHash: text("token_hash").notNull().unique(),
  // Step 6: "Sessions per device under Profile with revoke" needs
  // something recognizable to show ("Chrome on macOS") - captured once
  // at issue time (lib/session.ts), never re-parsed live, so a person's
  // list stays stable even if they change browsers on the same device.
  userAgent: text("user_agent"),
  expiresAt: text("expires_at").notNull(),
  createdAt: text("created_at").notNull(),
  signInSource: text("sign_in_source").$type<SessionSignInSource>().notNull().default("local"),
  // FACE-03: which device this session was issued to at redeem time
  // (routes/deviceAuth.ts, lib/session.ts's issueSession()), so a
  // robot's session is distinguishable from its pairing admin's
  // (middleware/auth.ts's requireDeviceSession()) - a route that hands
  // out plaintext biometric embeddings needs to know the caller is
  // really the paired device, not just any signed-in person. Null for
  // an ordinary PIN/password/passkey sign-in with no device involved.
  deviceId: text("device_id").references(() => devices.id),
});

// The one household-scope setup-state spec record. The JSON payload is
// validated against @maipai/spec's SetupState schema on every read/write;
// id is duplicated as the primary key so SQLite enforces one row per hub.
export const setupState = sqliteTable("setup_state", {
  slot: integer("slot").primaryKey(),
  value: text("value").notNull(),
}, (table) => [check("setup_state_singleton", sql`${table.slot} = 1`)]);

// Retained unread until the legacy-key transition ends; migration 0118 copies these rows.
export const personApiTokens = sqliteTable("person_api_tokens", {
  personId: text("person_id")
    .primaryKey()
    .references(() => people.id),
  tokenHash: text("token_hash").notNull().unique(),
  createdAt: text("created_at").notNull(),
  expiresAt: text("expires_at").notNull(),
  lastUsedAt: text("last_used_at"),
});

// Spec api-key record. Hashes and compatibility markers are hub-only.
export const apiKeys = sqliteTable("api_keys", {
  id: text("id").primaryKey(),
  personId: text("person_id").notNull().references(() => people.id),
  name: text("name").notNull(),
  scopes: text("scopes", { mode: "json" }).$type<("turn" | "code" | "settings" | "diagnose" | "engine" | "perception" | "notes" | "helper")[]>().notNull(),
  createdAt: text("created_at").notNull(),
  expiresAt: text("expires_at").notNull(),
  revokedAt: text("revoked_at"),
  status: text("status", { enum: ["active", "expired", "revoked", "suspended"] }).notNull(),
  lastUsedAt: text("last_used_at"),
  lastUsedFrom: text("last_used_from", { mode: "json" }).$type<{ place: "home_network" | "away"; address: string }>(),
  limits: text("limits", { mode: "json" }).$type<{ requests_per_minute: number }>().notNull(),
  hint: text("hint").notNull(),
  secretHash: text("secret_hash").unique(),
  legacyHash: text("legacy_hash").unique(),
  /** CODE-KEYS (slice four): a per-session coding key is bound to one Code session. Null for every ordinary key. Such a key is never listed, never shown, and ends with its turn. */
  sessionId: text("session_id"),
  /** The tier of the turn this session key was minted for (never raised by the gateway). Null for ordinary keys. */
  tier: text("tier", { enum: ["standard", "boost", "max"] }),
  legacyFormat: integer("legacy_format", { mode: "boolean" }).notNull().default(false),
  compatibility: integer("compatibility", { mode: "boolean" }).notNull().default(false),
  provenance: text("provenance").notNull(),
  hlc: text("hlc").notNull(),
  updatedAt: text("updated_at").notNull(),
});

// CODE-GIT-01: a person's link to a git host (spec git-connection). The token is a write-only secret: encrypted with the household
// keystore (lib/secrets), never returned by any route, wiped on revoke. `status` stores active, revoked or failing; "expired" is derived
// from `expires_at` at read time (lib/gitConnections.ts).
export const gitConnections = sqliteTable("git_connections", {
  id: text("id").primaryKey(),
  personId: text("person_id").notNull().references(() => people.id),
  kind: text("kind", { enum: ["github", "gitea"] }).notNull(),
  host: text("host").notNull(),
  account: text("account").notNull(),
  status: text("status", { enum: ["active", "expired", "revoked", "failing"] }).notNull(),
  expiresAt: text("expires_at"),
  tokenEncrypted: text("token_encrypted").notNull(),
  createdAt: text("created_at").notNull(),
  revokedAt: text("revoked_at"),
  lastCheckedAt: text("last_checked_at"),
  provenance: text("provenance").notNull(),
  hlc: text("hlc").notNull(),
  updatedAt: text("updated_at").notNull(),
}, (t) => [index("git_connections_person_idx").on(t.personId)]);

// ACCT-STORE-01: a person's linked mail/calendar account (spec linked-account). The secret (a password or an OAuth refresh token)
// is write-only: encrypted with the household keystore (lib/secrets), never named on any wire shape, wiped on revoke. `status`
// stores active, failing or revoked; "expired" is also derived from `expires_at` at read time, the way lib/gitConnections.ts does it.
export const linkedAccounts = sqliteTable("linked_accounts", {
  id: text("id").primaryKey(),
  personId: text("person_id").notNull().references(() => people.id),
  provider: text("provider").notNull(),
  account: text("account").notNull(),
  label: text("label"),
  auth: text("auth", { enum: ["password", "oauth"] }).notNull(),
  verbs: text("verbs", { mode: "json" }).$type<("mail_read" | "mail_send" | "calendar_read" | "calendar_write" | "contacts_read" | "contacts_write" | "video_read" | "video_write")[]>().notNull(),
  grantedScopes: text("granted_scopes", { mode: "json" }).$type<string[]>().notNull().default([]),
  status: text("status", { enum: ["active", "failing", "expired", "revoked"] }).notNull(),
  expiresAt: text("expires_at"),
  lastCheckedAt: text("last_checked_at"),
  secretEncrypted: text("secret_encrypted").notNull(),
  createdAt: text("created_at").notNull(),
  revokedAt: text("revoked_at"),
  provenance: text("provenance").notNull(),
  hlc: text("hlc").notNull(),
  updatedAt: text("updated_at").notNull(),
}, (t) => [index("linked_accounts_person_idx").on(t.personId)]);

// MAIL-ANALYZE-06: a person's local standing mail rules for one linked account (the iCloud-style set Home
// runs itself). One row per (person, linked account); `accountId` names the linked account but carries no
// foreign key on purpose: revoking an account leaves its rules to be removed through deleteLocalRules()
// rather than cascading under a reader that may still hold the row. `rulesJson` is the MailRule array and
// `logJson` the newest 200 firing entries, both validated at the store layer (lib/accounts/mailRulesStore.ts).
export const mailLocalRules = sqliteTable("mail_local_rules", {
  id: text("id").primaryKey(),
  personId: text("person_id").notNull().references(() => people.id),
  accountId: text("account_id").notNull(),
  rulesJson: text("rules_json").notNull().default("[]"),
  enabled: integer("enabled", { mode: "boolean" }).notNull().default(true),
  logJson: text("log_json").notNull().default("[]"),
  provenance: text("provenance").notNull(),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
  hlc: text("hlc").notNull(),
}, (t) => [uniqueIndex("mail_local_rules_person_account_idx").on(t.personId, t.accountId)]);

// CODE-AGENT-01: a Code app session (spec coding-session). `tier` is the person's stored choice and survives a restart; each turn clamps it and
// writes the corrected value back (lib/codingSessions.ts). The transcript is not stored here. Nothing in the queue or logs reads title or repo (rule 6a).
// A computer paired for "coding on another computer". Hub-only: the helper key is in `api_keys`; folder names are reported live and never stored.
// A revoked row stays, so a session that ran on it is never taken for a hub session.
export const codingComputers = sqliteTable("coding_computers", {
  id: text("id").primaryKey(),
  /** PC-GRANTS-01: who paired it (an admin). It gives nobody the computer: that is `computer_access`. */
  pairedByPersonId: text("paired_by_person_id").notNull().references(() => people.id),
  keyId: text("key_id").notNull(),
  name: text("name").notNull(),
  platform: text("platform", { enum: ["macos", "linux"] }).notNull(),
  /** P2: on a child's or teen's computer, the admin whose grant let it be set up. Null on an adult's. */
  setUpByPersonId: text("set_up_by_person_id").references(() => people.id),
  /** The highest level, the folders that may be granted and whether this is the hub's own machine: set on the computer, reported by its helper, read-only here. */
  ceiling: text("ceiling", { enum: ["look", "folders", "machine"] }).notNull().default("folders"),
  offeredFolders: text("offered_folders", { mode: "json" }).$type<string[]>(),
  hubHost: integer("hub_host", { mode: "boolean" }).notNull().default(false),
  createdAt: text("created_at").notNull(),
  lastSeenAt: text("last_seen_at"),
  revokedAt: text("revoked_at"),
  provenance: text("provenance").notNull(),
  hlc: text("hlc").notNull(),
  updatedAt: text("updated_at").notNull(),
});

/** PC-GRANTS-01: one person, one computer, one level (spec `computer-access`). Default none. */
export const computerAccess = sqliteTable("computer_access", {
  id: text("id").primaryKey(),
  personId: text("person_id").notNull().references(() => people.id),
  computerId: text("computer_id").notNull().references(() => codingComputers.id),
  level: text("level", { enum: ["look", "folders", "machine"] }).notNull(),
  /** Folder names from the computer's offer list. `*` is written only by the migration: every folder that computer offers. */
  folders: text("folders", { mode: "json" }).$type<string[]>().notNull(),
  approval: text("approval", { enum: ["ask_each", "no_ask"] }).notNull().default("ask_each"),
  hubData: integer("hub_data", { mode: "boolean" }).notNull().default(false),
  grantedByPersonId: text("granted_by_person_id").notNull().references(() => people.id),
  validFrom: text("valid_from").notNull(),
  validTo: text("valid_to"),
  revokedAt: text("revoked_at"),
  provenance: text("provenance").notNull(),
  hlc: text("hlc").notNull(),
  updatedAt: text("updated_at").notNull(),
});

/** PC-GRANTS-01: hub-internal record of what was asked, answered and run on a paired computer. The hub writes each row when it decides; no frame
 * writes one. Triggers refuse UPDATE and DELETE unless the retention or erasure job holds `computer_audit_unlock` inside its own transaction.
 * No foreign keys: a row outlives the computer and the session it names. Command text is kept on `asked` only. */
export const computerAudit = sqliteTable("computer_audit", {
  id: text("id").primaryKey(),
  computerId: text("computer_id").notNull(),
  personId: text("person_id").notNull(),
  sessionId: text("session_id"),
  kind: text("kind", { enum: ["grant_changed", "started", "asked", "answered_yes", "answered_no", "ran", "exit", "stopped", "revoked"] }).notNull(),
  level: text("level", { enum: ["look", "folders", "machine"] }),
  command: text("command"),
  at: text("at").notNull(),
}, (t) => [index("computer_audit_person").on(t.personId, t.at)]);
export const computerAuditUnlock = sqliteTable("computer_audit_unlock", { one: integer("one").primaryKey() });

export const codingSessions = sqliteTable("coding_sessions", {
  id: text("id").primaryKey(),
  personId: text("person_id").notNull().references(() => people.id),
  title: text("title").notNull(),
  repo: text("repo", { mode: "json" }).$type<Record<string, unknown>>().notNull(),
  environmentId: text("environment_id").notNull(),
  /** P2-T3: who does the work (spec coding-session.worker). Fixed for the life of the session; null means local. */
  worker: text("worker", { enum: ["local", "claude-code", "codex", "claude-api"] }),
  /** P2-T3: the model and effort the person chose for an outside worker, read at every turn (`modelId` below is provenance the agent reports back, never a choice). Null keeps the program's own default. */
  workerModel: text("worker_model"),
  effort: text("effort"),
  /** P2-T8: the session that started this one (a sub-session), or null. One level only: a child never has children. Soft link on purpose: a deleted or purged parent leaves the child readable. */
  parentSessionId: text("parent_session_id"),
  /** P2-T8: spec coding-session.parent.kind. Set exactly when parent_session_id is. */
  parentKind: text("parent_kind", { enum: ["delegate", "helper", "review"] }),
  /** The folder name on a paired computer this session works in (never a path). Null for a session on this hub. */
  computerFolder: text("computer_folder"),
  mode: text("mode", { enum: ["plan", "ask", "auto_edit", "unattended", "measure_first", "full_access"] }).notNull(),
  ledger: text("ledger", { mode: "json" }).$type<{ entries: { n: number; verb: "measure" | "fix" | "verify" | "note"; text: string; evidence?: string; fixes?: number[] }[] }>().notNull().default({ entries: [] }),
  state: text("state", { enum: ["queued", "starting", "working", "needs_you", "idle", "paused", "done", "failed", "blocked", "archived"] }).notNull(),
  unattendedCycles: text("unattended_cycles", { mode: "json" }).$type<{ passed: boolean; reason?: string }[]>().notNull().default([]),
  tier: text("tier", { enum: ["standard", "boost", "max"] }).notNull().default("standard"),
  network: text("network", { mode: "json" }).$type<{ policy: "none" | "hosts"; hosts: string[] }>().notNull(),
  mounts: text("mounts", { mode: "json" }).$type<string[]>(),
  modelId: text("model_id"),
  /** CODE-AGENT-01: the sandbox snapshots a session can go back to (spec coding-session.checkpoints), newest last. */
  /** The pull request Home opened for the session (spec coding-session.pull_request). */
  pullRequest: text("pull_request", { mode: "json" }).$type<{ url: string; number: number; draft: boolean }>(),
  checkpoints: text("checkpoints", { mode: "json" }).$type<{ id: string; at: string; label: string; files: number; /** P2 rewind: a git restore point taken at the end of a turn (lib/codingCheckpoints.ts); absent on a sandbox snapshot. */ git?: { tree: string; /** A paired computer's turn: the tree it started from (lib/codingComputerHistory.ts). */ before?: string; head: string | null; message_id: string | null; turn_id: string; previous_id: string | null; pinned?: boolean; hidden?: boolean } }[]>(),
  usage: text("usage", { mode: "json" }).$type<{ input_tokens: number; output_tokens: number }>().notNull(),
  changes: text("changes", { mode: "json" }).$type<{ files: number; additions: number; deletions: number }>().notNull(),
  tests: text("tests", { mode: "json" }).$type<{ exit: number; summary: string; command: string; at?: string } | null>(),
  /** PREP-31: spec coding-session.goal, written only by lib/codingGoal.ts. */
  goal: text("goal", { mode: "json" }).$type<{ text: string; source: "title" | "first_message" | "generated"; at: string; about?: string }>(),
  /** PREP-29: spec coding-session.plan, written only by lib/codingPlan.ts. */
  plan: text("plan", { mode: "json" }).$type<{ rev: number; updated_at: string; hlc: string; source: "todo_tool" | "acp_plan"; tool_calls_since_update: number; items: { id: string; text: string; about?: string | null; group?: string | null; state: "pending" | "running" | "done" | "failed" | "skipped"; set_by: "agent" | "hub"; started_at: string | null; ended_at: string | null; assignee_session_id: string | null }[] }>(),
  createdAt: text("created_at").notNull(),
  lastActivityAt: text("last_activity_at").notNull(),
  deletedAt: text("deleted_at"),
  trashUntil: text("trash_until"),
  /** CODE-UX-01: the owner's own list choices (not shared records, so not in the spec): when it was pinned, when it was archived (state is untouched, so an unarchived session keeps its state), and when the owner last opened it (unread = activity after this). */
  pinnedAt: text("pinned_at"),
  archivedAt: text("archived_at"),
  lastOpenedAt: text("last_opened_at"),
  provenance: text("provenance").notNull(),
  hlc: text("hlc").notNull(),
  updatedAt: text("updated_at").notNull(),
}, (t) => [index("coding_sessions_person_idx").on(t.personId), index("coding_sessions_parent_idx").on(t.parentSessionId)]);

// P2-T8: a worker's own helper (a sub-agent it started inside its turn), kept as one summary row on the session, never as a session of its own.
// Written only through lib/codingChildLinks.ts, which asks mayRetain first (RETENTION_POINTS code_helper_summary). Owner only; household logs never read it (rule 6a).
export const codingHelpers = sqliteTable("coding_helpers", {
  id: text("id").primaryKey(),
  sessionId: text("session_id").notNull().references(() => codingSessions.id, { onDelete: "cascade" }),
  personId: text("person_id").notNull().references(() => people.id, { onDelete: "cascade" }),
  /** The worker's own id for the helper (a tool call id). One row per session and helper id. */
  helperId: text("helper_id").notNull(),
  name: text("name").notNull(),
  task: text("task"),
  state: text("state", { enum: ["running", "done", "failed", "cancelled"] }).notNull(),
  summary: text("summary"),
  childSessionId: text("child_session_id"),
  startedAt: text("started_at").notNull(),
  endedAt: text("ended_at"),
  provenance: text("provenance").notNull(),
  hlc: text("hlc").notNull(),
}, (t) => [uniqueIndex("coding_helpers_session_helper_idx").on(t.sessionId, t.helperId)]);

// CODE-AGENT-01: a Code session's transcript. Parts are stored already credential-redacted (lib/codingRedact.ts); a message never reaches a job or a household log.
export const codingMessages = sqliteTable("coding_messages", {
  id: text("id").primaryKey(),
  sessionId: text("session_id").notNull().references(() => codingSessions.id),
  personId: text("person_id").notNull().references(() => people.id),
  seq: integer("seq").notNull(),
  role: text("role", { enum: ["user", "agent", "system"] }).notNull(),
  parts: text("parts", { mode: "json" }).$type<Record<string, unknown>[]>().notNull(),
  createdAt: text("created_at").notNull(),
  hlc: text("hlc").notNull(),
}, (t) => [index("coding_messages_session_idx").on(t.sessionId, t.seq)]);

// W3-H: the messages waiting behind a running turn. They live in the database so a restart leaves them where they were, in order.
export const codingQueuedMessages = sqliteTable("coding_queued_messages", {
  id: text("id").primaryKey(),
  sessionId: text("session_id").notNull().references(() => codingSessions.id, { onDelete: "cascade" }),
  personId: text("person_id").notNull().references(() => people.id, { onDelete: "cascade" }),
  position: integer("position").notNull(),
  text: text("text").notNull(),
  createdAt: text("created_at").notNull(),
}, (t) => [index("coding_queued_messages_session_idx").on(t.sessionId, t.position)]);

// CODE-08: one row per changed message, moved to a new `rev` on every change. SQLite triggers (the migration) write it in the same transaction as the
// message itself, so a change is journaled before any reader can send it to a client. Ids only, never content.
export const codingChangeJournal = sqliteTable("coding_change_journal", {
  rev: integer("rev").primaryKey({ autoIncrement: true }),
  sessionId: text("session_id").notNull().references(() => codingSessions.id, { onDelete: "cascade" }),
  messageId: text("message_id").notNull(),
}, (t) => [uniqueIndex("coding_change_journal_message_idx").on(t.messageId), index("coding_change_journal_session_idx").on(t.sessionId, t.rev)]);

// CODE-08: the Code commands already received, by the id the client sent with each, so a resend answers the same and runs nothing again.
export const codingCommands = sqliteTable("coding_commands", {
  personId: text("person_id").notNull().references(() => people.id, { onDelete: "cascade" }),
  id: text("id").notNull(),
  fingerprint: text("fingerprint").notNull(),
  /** Null while the command is running (or if the hub stopped during it). */
  status: integer("status"),
  body: text("body"),
  createdAt: text("created_at").notNull(),
}, (t) => [primaryKey({ columns: [t.personId, t.id] })]);

// CODE-AGENT-01: the person's audit trail (spec coding-event). Person scope, owner only; household logs never read it.
export const codingEvents = sqliteTable("coding_events", {
  id: text("id").primaryKey(),
  sessionId: text("session_id").notNull().references(() => codingSessions.id),
  personId: text("person_id").notNull().references(() => people.id),
  at: text("at").notNull(),
  kind: text("kind").notNull(),
  detail: text("detail", { mode: "json" }).$type<Record<string, unknown>>().notNull(),
  provenance: text("provenance").notNull(),
  hlc: text("hlc").notNull(),
}, (t) => [index("coding_events_session_idx").on(t.sessionId, t.at)]);

// Backs the spec's {prefix}{seq}-{device6} id shape (3.1) for
// memory/entity/episode records: one monotonic counter per record_kind.
// See lib/id.ts.
export const idSequences = sqliteTable("id_sequences", {
  kind: text("kind").primaryKey(),
  next: integer("next").notNull(),
});

// Mirrors spec/schemas/memory-record.schema.json (4.4): one table for all
// three record_kinds (memory, entity, episode), matching the spec's "one
// row, one field set" shape. Never hard-deleted at all, as of step 10
// (session-a-intelligence.md): `forget()` used to be the one real DELETE
// (2.2's privacy architecture, the deliberate per-person erasure right),
// but a hard delete cannot be told apart from "never existed" once a
// robot or a second hub syncs - a device offline during the forget could
// resurrect the record right back. `forget()` now tombstones instead
// (status: archived, text and embeddingSpace wiped, deletedAt set),
// keeping the row itself as proof the erasure happened.
export const memoryRecords = sqliteTable("memory_records", {
  id: text("id").primaryKey(),
  recordKind: text("record_kind").notNull(),
  text: text("text").notNull(),
  category: text("category").notNull(),
  tier: text("tier").notNull(),
  status: text("status").notNull(),
  scope: text("scope").notNull(),
  person: text("person").references(() => people.id),
  companionId: text("companion_id"),
  // Step 3a: the entity this record is about (entities.id), when the
  // judge or a person could name one; null otherwise.
  subjectId: text("subject_id"),
  source: text("source").notNull(),
  factConfidence: real("fact_confidence"),
  confidenceEvidence: text("confidence_evidence").notNull().default("[]"),
  // CL-FOUNDATION (continual-learning design section 4): optional learning fields, null on every row written before them.
  factType: text("fact_type"),
  beliefStatus: text("belief_status"),
  origin: text("origin"),
  cardinality: text("cardinality"),
  derivedFrom: text("derived_from"),
  blockedUntil: text("blocked_until"),
  evidence: text("evidence"),
  conflictsWith: text("conflicts_with").notNull().default("[]"),
  importance: real("importance").notNull(),
  pinned: integer("pinned", { mode: "boolean" }).notNull().default(false),
  sensitive: integer("sensitive", { mode: "boolean" }).notNull().default(false),
  // NAT-07c: the judge's withholding tag at extraction; null on rows written before it existed.
  offerWithheld: integer("offer_withheld", { mode: "boolean" }),
  // NAT-07b: why the record left the active set (end_date, decay, person, edit, forgotten); null on rows written before it and on archive paths that do not set it.
  archivedReason: text("archived_reason"),
  childDisclosure: text("child_disclosure").notNull().default("child_ok"),
  childDisclosureSetBy: text("child_disclosure_set_by"),
  childDisclosureSetAt: text("child_disclosure_set_at"),
  uses: integer("uses").notNull().default(0),
  createdAt: text("created_at").notNull(),
  lastUsedAt: text("last_used_at").notNull(),
  validFrom: text("valid_from"),
  validTo: text("valid_to"),
  dueAt: text("due_at"),
  expiredAt: text("expired_at"),
  supersededBy: text("superseded_by"),
  embeddingSpace: text("embedding_space"),
  // Step 10: hlc set from lib/hlc.ts on every real state change (an
  // insert, a status/tier/text change) - NOT on a plain usage bump
  // (uses/lastUsedAt from a recall touching this record), a deliberate
  // exclusion documented at bumpMatchUsage() itself: hlc exists to
  // resolve conflicts on the record's actual synced content, and
  // stamping it on every read-driven usage bump would make a purely
  // local read look like a newer edit than a genuine concurrent one.
  hlc: text("hlc").notNull(),
  // Set only by forget() (a tombstone) - distinct from a PERSON's own
  // deletedAt (people.deletedAt): this is about one memory, never the
  // whole person. isNull(deletedAt) is NOT how active-vs-tombstoned is
  // checked day to day (status = 'active' already does that everywhere
  // recall/list/similarByVector query); this column exists specifically
  // for exportPerson() to skip tombstones without a second status value.
  deletedAt: text("deleted_at"),
  deviceId: text("device_id").references(() => devices.id, { onDelete: "cascade" }),
  createdBy: text("created_by").references(() => people.id, { onDelete: "set null" }),
}, (table) => [index("memory_records_status_scope_person_idx").on(table.status, table.scope, table.person), index("memory_records_device_id_idx").on(table.deviceId), index("memory_records_companion_idx").on(table.companionId, table.status).where(sql`${table.companionId} IS NOT NULL`)]);

export const memoryJudgeForgets = sqliteTable("memory_judge_forgets", {
  id: text("id").primaryKey(),
  personId: text("person_id").notNull().references(() => people.id, { onDelete: "cascade" }),
  forgottenAt: text("forgotten_at").notNull(),
  // MEM-05: when the quiet-saved fact was saved (no text), and the row kind: 'forget', 'auto_off' (saving was switched off) or 'reset' (the person turned it back on).
  savedAt: text("saved_at"),
  kind: text("kind").notNull().default("forget"),
}, (table) => [index("memory_judge_forgets_person_time").on(table.personId, table.forgottenAt)]);

// MEM-07: what a forgotten fact leaves behind so quiet extraction cannot
// write it back: a one-way hash of the normalized text, the vector (no
// readable text), hashed content words and the hashed subject. Per person;
// goes with the person.
export const memoryForgottenFacts = sqliteTable("memory_forgotten_facts", {
  id: text("id").primaryKey(),
  personId: text("person_id").notNull().references(() => people.id, { onDelete: "cascade" }),
  keyHash: text("key_hash").notNull(),
  space: text("space"),
  dims: integer("dims"),
  preprocess: text("preprocess"),
  vector: blob("vector", { mode: "buffer" }),
  wordHashes: text("word_hashes").notNull().default("[]"),
  subjectKey: text("subject_key"),
  forgottenAt: text("forgotten_at").notNull(),
}, (table) => [index("memory_forgotten_facts_person_idx").on(table.personId, table.forgottenAt)]);

// MEM-03: a risky quiet-saved fact (inferred, health, money, about another
// person, about a child) waits here for its person to accept or discard it.
// Never a memory record until accepted, so it is not recalled, listed, synced
// or exported. Per person; goes with the person; expires after 30 days.
export const memoryReviewItems = sqliteTable("memory_review_items", {
  id: text("id").primaryKey(),
  personId: text("person_id").notNull().references(() => people.id, { onDelete: "cascade" }),
  text: text("text").notNull(),
  evidence: text("evidence").notNull(),
  reason: text("reason").notNull(), // inferred|health|money|about_other|child
  category: text("category").notNull(),
  tier: text("tier").notNull(),
  importance: real("importance").notNull(),
  sensitive: integer("sensitive", { mode: "boolean" }).notNull().default(false),
  offerWithheld: integer("offer_withheld", { mode: "boolean" }),
  validFrom: text("valid_from"),
  validTo: text("valid_to"),
  subjectName: text("subject_name"),
  subjectKind: text("subject_kind"),
  source: text("source").notNull(),
  // The active record this fact would replace when accepted (a correction); shown as "replaces an earlier fact".
  replacesId: text("replaces_id"),
  space: text("space"),
  dims: integer("dims"),
  preprocess: text("preprocess"),
  vector: blob("vector", { mode: "buffer" }),
  createdAt: text("created_at").notNull(),
  expiresAt: text("expires_at").notNull(),
}, (table) => [index("memory_review_items_person_idx").on(table.personId, table.createdAt)]);

export const talentResearchRuns = sqliteTable("talent_research_runs", {
  id: text("id").primaryKey(),
  synthId: text("synth_id").notNull(),
  ranAt: text("ran_at").notNull(),
  dayKey: text("day_key").notNull(),
  facts: integer("facts").notNull(),
  views: integer("views").notNull(),
  style: integer("style").notNull(),
}, (table) => [index("talent_research_runs_day").on(table.dayKey)]);

// PERF-4 (code review, 2026-09-06): recall() and similarByVector() both
// filter on status (always) plus scope/person (often) before ever
// touching a vector - without this, every recall was a full table scan
// regardless of how selective those filters were. No index bump to
// CURRENT_SCHEMA_VERSION (schema-version.ts): that comment scopes the
// bump to an added/removed/renamed table or column, which changes what
// a rollback could read incorrectly - a new index changes neither, and
// an older build opening a database that already has it is unaffected.

// Step 5's real vector store: never a spec-shaped record itself (the
// spec's own memory-record.schema.json comment already says why -
// "embeddings themselves never sync, embedding_space only names the
// space" - so this is hub-internal, the same "recognized but not spec-
// synced" posture conversation_turns/scheduled_jobs already have.
// `space` names the embedding model (`llm.ts`'s `embed()` reports the
// real one at call time, "nomic-embed-text-v1.5" today, "stub-embed" in
// tests - never hardcoded here); `vector` is a raw Float32 buffer (4
// bytes per dim, `dims` says how many), brute-force cosine in JS at
// household scale per the plan's own words, not sqlite-vec or any ANN
// index this scale doesn't need yet.
export const memoryEmbeddings = sqliteTable("memory_embeddings", {
  memoryId: text("memory_id")
    .primaryKey()
    .references(() => memoryRecords.id),
  space: text("space").notNull(),
  dims: integer("dims").notNull(),
  vector: blob("vector", { mode: "buffer" }).notNull(),
  hlc: text("hlc").notNull(),
  preprocess: text("preprocess").notNull().default("v1"),
});

// The retry queue for a record written while the embed backend was down
// (step 5: "queue the id in a pending_embeddings list, a core job
// retries every minute"). One row per memory record still waiting, not
// a log of every attempt - a record that successfully embeds is simply
// removed.
export const pendingEmbeddings = sqliteTable("pending_embeddings", {
  memoryId: text("memory_id")
    .primaryKey()
    .references(() => memoryRecords.id),
  queuedAt: text("queued_at").notNull(),
});

// CHAT-06: pending work for a memory record whose ingestion step failed.
// One row per record still waiting, removed when the work is done.
// Distinct from pendingEmbeddings: this tracks the ingestion pipeline
// step (embed or dedupe), while pendingEmbeddings tracks the embedding
// step specifically for the drain loop.
export const pendingMemoryWork = sqliteTable("pending_memory_work", {
  memoryId: text("memory_id")
    .primaryKey()
    .references(() => memoryRecords.id),
  reason: text("reason").notNull(), // "embed_failed" | "dedupe_failed"
  queuedAt: text("queued_at").notNull(),
});

// Episodes: every turn verbatim, one row per side (user and assistant),
// searchable by full-text and vector. Used for hybrid recall of what was
// said earlier, with timestamps for "last week" style queries. skipped
// entirely for safety_refuse turns and for empty sides.
export const episodes = sqliteTable(
  "episodes",
  {
    id: text("id").primaryKey(),
    turnId: text("turn_id")
      .notNull()
      .references(() => conversationTurns.id),
    conversationId: text("conversation_id").references(() => conversations.id),
    personId: text("person_id")
      .notNull()
      .references(() => people.id),
    speaker: text("speaker").notNull(), // "user" | "assistant"
    text: text("text").notNull(),
    createdAt: text("created_at").notNull(),
    hlc: text("hlc").notNull(),
  },
  (table) => [
    index("episodes_person_id_created_at_idx").on(table.personId, table.createdAt),
    index("episodes_turn_id_idx").on(table.turnId),
  ],
);

// Episode embeddings and pending queue, mirroring memoryEmbeddings and
// pendingEmbeddings for episodes instead of memory records.
export const episodeEmbeddings = sqliteTable("episode_embeddings", {
  episodeId: text("episode_id")
    .primaryKey()
    .references(() => episodes.id),
  space: text("space").notNull(),
  dims: integer("dims").notNull(),
  vector: blob("vector", { mode: "buffer" }).notNull(),
  hlc: text("hlc").notNull(),
  preprocess: text("preprocess").notNull().default("v1"),
});

export const pendingEpisodeEmbeddings = sqliteTable("pending_episode_embeddings", {
  episodeId: text("episode_id")
    .primaryKey()
    .references(() => episodes.id),
  queuedAt: text("queued_at").notNull(),
});

// The weekly contradiction sweep is deliberately resumable across runs:
// a busy household skips an LLM check but must not lose that pair, and
// the scan itself has a separate visited-pair ceiling. This household-
// wide cursor records the last pair visited in the current deterministic
// group ordering; it is cleared only after the sweep reaches its end.
export const memoryConsolidationCursor = sqliteTable("memory_consolidation_cursor", {
  id: integer("id").primaryKey(),
  groupKey: text("group_key").notNull(),
  afterAId: text("after_a_id").notNull(),
  afterBId: text("after_b_id").notNull(),
});

// Mirrors spec/schemas/setting-value.schema.json (4.6): one row per
// (scope, key), scope holding the full spec string ("household",
// "person:<id>", or "device:<id>") rather than a separate kind+id pair,
// so this table matches the spec shape exactly with no denormalization.
// `value` is JSON-serialized (its real shape depends on the key's
// selector in the registry, spec/settings/keys.json, validated at the
// lib/settings.ts layer, not by SQLite). Deleting a row (a settings
// "reset") is always a genuine erasure, not a tombstone: unlike memory,
// nothing here promises "never hard-deletes" and a reset-to-default has
// no reason to keep history.
export const settingsValues = sqliteTable(
  "settings_values",
  {
    scope: text("scope").notNull(),
    key: text("key").notNull(),
    value: text("value").notNull(),
    hlc: text("hlc").notNull(),
    source: text("source").notNull(),
    // SETTINGS-LAYERS-01: who wrote a user-override row (`self`, `system` or an admin's id).
    // Null on every row written before layers existed. List keys keep this per entry inside the
    // value instead (spec SettingsDelta).
    setBy: text("set_by"),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [primaryKey({ columns: [table.scope, table.key] })],
);

export const musicLyricTranslations = sqliteTable("music_lyric_translations", {
  id: text("id").primaryKey(),
  mediaId: text("media_id").notNull(),
  language: text("language").notNull(),
  sourceHash: text("source_hash").notNull(),
  linesJson: text("lines_json").notNull(),
  createdAt: text("created_at").notNull(),
  hlc: text("hlc").notNull(),
}, (table) => [uniqueIndex("music_lyric_translations_key").on(table.mediaId, table.language)]);

// The durable scheduler port (4.7): "one-shot and recurring jobs...
// persisted, survives restarts." Not a spec 3.1 record type (chapter 3's
// own record table has no Job entry, and 4.7 doesn't ask for one), so
// this is hub-internal storage, not a spec/schemas/*.schema.json shape,
// the same way `sessions` and `id_sequences` are internal. See
// lib/scheduler.ts for why, and what's deferred (device targets,
// quiet-hours, the notification system) until this needs to be a spec
// shape for real robot parity.
// Conversations (4.14, session-a-intelligence.md step 3): the thread
// itself, spec-shaped (spec/schemas/conversation.schema.json) unlike
// conversation_turns below, which stays hub-internal - the individual
// turns remain a flat per-turn log; this is what a title, a rolling
// summary, and open/closed/deleted lifecycle hang off. One open
// conversation per (person, surface) at a time in practice, enforced by
// lib/conversationHistory.ts's resolveOrCreateConversation(), not a DB
// constraint here (a closed or deleted conversation for the same pair
// may coexist, same as any append-only history).
// CHAT-PROJECT-01 (PROJECTS-01a): a chat folder, shown to people as a
// Project in the chat column. Spec-shaped (spec/schemas/chat-folder.
// schema.json, spec-v0.1.87); every read and write crosses the generated
// ChatFolder validator in lib/chatFolders.ts. One person's own; a parent
// may make a child's. Deleting one is a tombstone (deleted_at) and sets
// its conversations' folder_id back to null, so the chats stay.
export const chatFolders = sqliteTable(
  "chat_folders",
  {
    id: text("id").primaryKey(),
    personId: text("person_id")
      .notNull()
      .references(() => people.id),
    name: text("name").notNull(),
    sortOrder: integer("sort_order").notNull().default(0),
    source: text("source").notNull().default("hub"), // hub|local
    provenance: text("provenance").notNull(),
    hlc: text("hlc").notNull(),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
    deletedAt: text("deleted_at"),
    // PROJECTS-P1 (spec-v0.1.90): the project's look, notes and settings.
    color: text("color").notNull().default("neutral"),
    icon: text("icon").notNull().default("folder"),
    description: text("description").notNull().default(""),
    instructions: text("instructions").notNull().default(""),
    pinned: integer("pinned", { mode: "boolean" }).notNull().default(false),
    pinnedAt: text("pinned_at"),
    archivedAt: text("archived_at"),
    // Rows that existed before the field read "shared" (what they always did);
    // createChatFolder writes "project_only" for a new project.
    memoryMode: text("memory_mode").notNull().default("shared"), // shared|project_only
  },
  (table) => [index("chat_folders_person_idx").on(table.personId)],
);

// PROJECTS-P1: who a project is shared with (ChatFolder.shares). One row per
// member; the owner is the folder's own person_id and never a row here.
export const chatFolderShares = sqliteTable(
  "chat_folder_shares",
  {
    folderId: text("folder_id")
      .notNull()
      .references(() => chatFolders.id),
    personId: text("person_id")
      .notNull()
      .references(() => people.id),
    role: text("role").notNull(), // can_use|can_edit
    createdAt: text("created_at").notNull(),
  },
  (table) => [primaryKey({ columns: [table.folderId, table.personId] }), index("chat_folder_shares_person_idx").on(table.personId)],
);

export const conversations = sqliteTable(
  "conversations",
  {
    id: text("id").primaryKey(),
    personId: text("person_id")
      .notNull()
      .references(() => people.id),
    surface: text("surface").notNull(),
    placement: text("placement").notNull().default("chat"),
    mode: text("mode").notNull().default("chat"), // chat|research
    // CODE-07: one owner-managed coding workspace attached to this chat.
    codingSessionId: text("coding_session_id").references(() => codingSessions.id, { onDelete: "set null" }),
    companionId: text("companion_id"),
    title: text("title"),
    pinned: integer("pinned", { mode: "boolean" }).notNull().default(false),
    // PROJECTS-01a: the chat folder (a Project on screen) this chat sits in.
    folderId: text("folder_id").references(() => chatFolders.id),
    // CONV-ARCHIVE-01: a shelved chat leaves the default list but keeps its turns. Hub-internal
    // (not on the spec Conversation record), surfaced on ConversationSummary only.
    archived: integer("archived", { mode: "boolean" }).notNull().default(false),
    // HOME-01: the one helper thread an adult has (briefs, task questions and task reports arrive in it). Hub-internal;
    // the partial unique index below is what stops a second one after a restart or on a second device.
    helper: integer("helper", { mode: "boolean" }).notNull().default(false),
    // ACCT-TAINT-02: the two taint bits belong to the conversation, not one run.
    // Set on the first read that sees untrusted or private content and never
    // cleared, so they survive a summary fold and a restart. A flagged chat is
    // never answered by an engine off the MaiPai Stack.
    untrusted: integer("untrusted", { mode: "boolean" }).notNull().default(false),
    private: integer("private", { mode: "boolean" }).notNull().default(false),
    // CHAT-TITLE-01: who last decided `title`. user = a person renamed it (never overwritten);
    // model = written after the first exchange; skipped = the output gate refused the model's
    // title (decided once, not retried). null = still open to a model title.
    titleSource: text("title_source"),
    settings: text("settings"),
    deviceId: text("device_id").references(() => devices.id, { onDelete: "set null" }),
    status: text("status").notNull().default("open"), // open|closed|deleted
    summary: text("summary"),
    summaryThroughTurn: text("summary_through_turn"),
    source: text("source").notNull().default("hub"), // hub|local
    // Session C step 2: JSON-encoded PendingAsk (the retired turn engine) or null.
    // Set either by a Tier 2 tool proposal naming a `consequential`
    // package (waiting on the person's yes/no) or by a recipe result's
    // own `ask`/`confirm` field (spec/schemas/result.schema.json - typed
    // there since step 6, session-a-intelligence.md, but no recipe
    // interpreter step can SET either field yet: spec/interpreters/**
    // is Session D's file, so this consumption path is real and tested
    // against a hand-built PluginResult, genuinely unreachable by any
    // bundled package until D adds the op). Matched against the NEXT
    // utterance, before the floor, then cleared either way - never left
    // open past one turn.
    pendingAsk: text("pending_ask"),
    hlc: text("hlc").notNull(),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  // resolveOrCreateConversation()/createConversation()/listConversations()/
  // clearConversations() all filter by (person_id, surface, status) on
  // every turn - a code review, 2026-09-05, found conversation_turns got
  // its own index in this same diff but this table was missed.
  (table) => [
    index("conversations_person_surface_status_idx").on(table.personId, table.surface, table.status),
    index("conversations_mode_idx").on(table.mode),
    index("conversations_device_id_idx").on(table.deviceId),
    uniqueIndex("conversations_helper_one_idx").on(table.personId).where(sql`helper = 1`),
  ],
);

// CODE-08 step 1 (DDL only, nothing reads or writes it yet): the lossless copy of one coding message, hung off the conversation turn that carries it.
// One row per coding_messages row, parts byte for byte. Down path: DROP TABLE conversation_turn_parts (nothing else references it).
export const conversationTurnParts = sqliteTable("conversation_turn_parts", {
  id: text("id").primaryKey(),
  turnId: text("turn_id").notNull().references(() => conversationTurns.id, { onDelete: "cascade" }),
  messageId: text("message_id").notNull(),
  seq: integer("seq").notNull(),
  role: text("role", { enum: ["user", "agent", "system"] }).notNull(),
  parts: text("parts", { mode: "json" }).$type<Record<string, unknown>[]>().notNull(),
  messageCreatedAt: text("message_created_at").notNull(),
  sourceHlc: text("source_hlc").notNull(),
  hlc: text("hlc").notNull(),
}, (t) => [
  uniqueIndex("conversation_turn_parts_message_idx").on(t.messageId),
  index("conversation_turn_parts_turn_idx").on(t.turnId, t.seq),
]);

// Conversation history (4.14, split): one row per completed turn, kept per person and surface.
export const conversationTurns = sqliteTable(
  "conversation_turns",
  {
    id: text("id").primaryKey(),
    personId: text("person_id")
      .notNull()
      .references(() => people.id),
    surface: text("surface").notNull(),
    // Nullable: a migration backfills one conversation per (person, surface)
    // for every pre-existing row (step 3), but every real write path now
    // sets this - lib/conversationHistory.ts's logTurn() requires it as a
    // real parameter. Only nullable for the backfilled history's sake.
    conversationId: text("conversation_id").references(() => conversations.id),
    userText: text("user_text").notNull(),
    // UPLOAD-IMG-01: additive structured parts on the person's message.
    // Contains only attachment ids and display metadata, never image bytes.
    images: text("images"),
    audio: text("audio"),
    replyText: text("reply_text").notNull(),
    // Spec 4.5: point-in-time identity of the persona that answered; null for old and bare turns.
    answeredBy: text("answered_by"),
    // ANSWER-IMG-02, legacy since GENUI-05 (read only, never written): the pictures shown with a reply stored before
    // the gallery became an `image_gallery` block (wire.ts's AnswerImageSet as JSON). conversationHistory.ts reads it
    // as that block; new turns store the gallery in `blocks` and leave this null.
    answerImages: text("answer_images"),
    // GENUI-02: validated, age-filtered AnswerBlock records in tool-call order.
    blocks: text("blocks"),
    source: text("source").notNull(), // "safety_refuse" | "plugin" | "plugin_error" | "command" | "command_error" | "model" | "confirm" | "policy" (wire.ts's TurnValue.source)
    pluginId: text("plugin_id"),
    commandId: text("command_id"),
    safetyFlagged: integer("safety_flagged", { mode: "boolean" }).notNull().default(false),
    safetyAction: text("safety_action").notNull(), // "allow" | "allow_with_resources" | "refuse"
    // ADMIN-COMPARE-01 (b): true when this turn ran the bare-mode
    // bypass (no persona, no routing, no packages - the minor safety
    // pass is never part of the bypass, it runs unconditionally either
    // way). The switch itself is ephemeral, session-local React state
    // on the admin's own screen, never persisted or synced - this
    // column is the durable record of which turns were bare, written
    // once at logTurn() time, never derived or backfilled later.
    // Hub-internal like judgeStatus/outcomes/stats below, not part of
    // the synced conversation record.
    bare: integer("bare", { mode: "boolean" }).notNull().default(false),
    // Captured at write time, not re-derived by joining to `people` later:
    // a person's role can change, and this must reflect who they were when
    // they spoke, the same "recorded, not recomputed" reasoning
    // memory-record scoping already uses.
    minorSpeaker: integer("minor_speaker", { mode: "boolean" }).notNull().default(false),
    createdAt: text("created_at").notNull(),
    // The memory judge's own poison guard (step 6, session-a-
    // intelligence.md): null means "not judged yet" (every pre-existing
    // row, and every new one until the core job reaches it), "done" and
    // "failed" are terminal - a turn is judged at most once, ever, never
    // re-queued by a later run. judgeAttempts counts extraction failures
    // only (a dedupe-round failure never counts, lib/memoryJudge.ts's own
    // header explains why); it hits judge_attempts_max and flips to
    // "failed" rather than retrying forever on a turn the model can't
    // seem to parse.
    judgeStatus: text("judge_status"),
    judgeAttempts: integer("judge_attempts").notNull().default(0),
    // CHAT-15: the typed outcomes of every package call this turn ran,
    // parked, or rejected (lib/turnContext.ts's ToolExecutionOutcome[]
    // as JSON; null for a turn that proposed none). Hub-internal like
    // judge_status: read back by lib/conversationHistory.ts's
    // outcomesForConversation() for the composer (CHAT-16) and the
    // guards, never by the judge, never a memory record.
    outcomes: text("outcomes"),
    // COMP-01: a validated TurnArtifact, null until a document builder
    // writes one beside the retained outcomes.
    document: text("document"),
    sources: text("sources"),
    media: text("media"),
    // STATS-01: nullable engine telemetry for the adult advanced view.
    // Hub-internal and additive, not part of the synced conversation record.
    stats: text("stats"),
    // REASONING-02: the reasoning that led to a tool call (wire.ts's
    // TurnValue.reasoning), null for every prose reply and every row
    // written before this item. Hub-internal like judge_status/outcomes,
    // not part of the synced conversation record; the wire-drop for a
    // minor's turn happens at read time too (conversationHistory.ts's
    // list()/listConversationTurns()), gated on the reading actor's own
    // band, not just at turn-response time.
    reasoning: text("reasoning"),
    // ACT-01: the turn's frozen TurnSignal (spec/schemas/turn-signal.
    // schema.json as JSON), computed before routing and never
    // recomputed, the judge's queue key and REVIEW-01's record of what
    // the engine believed. Null on every row written before ACT-01.
    signal: text("signal"),
    // ACT-03: the frozen ReplyPlan computed beside the signal.
    plan: text("plan"),
    // RVW-1: which rung answered the turn (lib/ruleNames.ts's Rung:
    // typed_source, search, model_knowledge, failed, none), whether the
    // next turn corrected it (its signal's repair with target hub; set
    // on this row when that turn is logged), and the deterministic
    // rules that fired on the turn (a JSON list of lib/ruleNames.ts's
    // names plus the guard hits as `guard.<reason>`), the labels the
    // weekly export (scripts/bench/labels.ts) reads. Null on rows
    // written before RVW-1.
    rung: text("rung"),
    correctedNextTurn: integer("corrected_next_turn"),
    rules: text("rules"),
    // SAFETY-01: the turn carried the self-harm category on its input
    // or its output classification, whatever the reply's own action
    // (a refused reply keeps it). The conversation's crisis state reads
    // the latest turns for it; every reply in the state carries the
    // crisis overlay, which is derived, never stored.
    crisisSignal: integer("crisis_signal", { mode: "boolean" }).notNull().default(false),
    // ASK-01: the turn's SubjectRef list (spec/schemas/subject-ref.
    // schema.json as JSON): the names the turn resolved and the ones it
    // could not, read back by the next turn so a pronoun-only turn
    // ("should he be outside in this heat") keeps its subject, and by
    // CHAT-13's stack. Null on rows written before ASK-01 and on a
    // turn that named nothing.
    subjects: text("subjects"),
    speakerEvidence: text("speaker_evidence"),
    present: text("present"),
    // Session C step 1: null for every non-plugin turn (a command, the
    // model, a safety refusal). "pattern"/"embedding"/"keyword" for a
    // plugin turn - which tier of route()'s decision actually fired it,
    // and its own score (1.0 for a pattern; the real cosine or the
    // keyword-overlap fallback score otherwise) - lib/conversationHistory.ts's
    // routingStats() aggregates these; RoutingStatsSection.tsx (Session E's
    // file) doesn't render them yet, a noted frontend follow-up.
    routingTier: text("routing_tier"),
    routingScore: real("routing_score"),
    // getmaipai/home#78: the guard reason when a guard REPLACED this reply
    // with its own honest line (lib/guards.ts's GuardReason); null when
    // the reply stood as the model wrote it, and null too when a cuttable
    // guard only dropped the tail and kept the model's own prefix (the
    // stored text is then a real, shortened answer). The episode store
    // (lib/episodes.ts) tells a canned line from an answer by this field
    // alone, never by the text.
    guardReason: text("guard_reason"),
    // getmaipai/home#60: the id of the turn this one replaces when a
    // person edits an earlier message and resends - an edit branch
    // within this hub-internal utterance log, not a property of the
    // synced conversation thread record, so this stays a plain column
    // here (no spec/schemas/ change - coordinator ruling, 2026-09-13,
    // docs/dev/session-b.md has the full reasoning), the same "no FK
    // constraint, just an id" shape `memoryRecords.supersededBy` already
    // uses for the identical self-referencing relationship. Null for
    // every ordinary turn; set only on the NEW row an edit-and-resend
    // creates, never on the old one it replaces (the old row is left
    // exactly as it was, still readable as the other branch).
    supersedes: text("supersedes"),
    // CHAT-STREAM: the explicit synced branch relationship. A normal
    // follow-up points at the latest chosen turn; an edit or regenerated
    // alternative points at the replaced turn's parent so its siblings
    // share one branch slot. Legacy rows use the derived values in the
    // migration and keep `supersedes` for the hub's existing context logic.
    parentTurnId: text("parent_turn_id"),
    branchChosen: integer("branch_chosen", { mode: "boolean" }).notNull().default(true),
    // Step 10: not a spec-shaped record itself (conversation_turns stays
    // hub-internal, see the table's own header above), but the plan's
    // own text still asks for it here so a synced conversation's
    // individual turns carry a real clock stamp too, not just the
    // conversation thread they belong to.
    hlc: text("hlc").notNull(),
    // getmaipai/home#131: "running" the moment insertProvisionalTurn()
    // (lib/conversationHistory.ts) writes this row - the exact point a
    // real turn's own id first satisfies the FK any mid-turn write
    // (host.artifact.create() included) needs - "done" once logTurn()
    // updates the same row in place with the completed turn's real
    // values. Every reader of this table that scans by conversation_id
    // or person_id rather than this exact id (buildConversationWindow(),
    // the branch-sibling queries, recentTurnSafety(), the memory judge's
    // queue, retention/summarization) must exclude "running" rows - a
    // still-in-flight turn is not yet real history, its replyText/
    // source/safetyAction are placeholders, and treating it as a
    // finished sibling corrupts the branch-winner walk (a self-
    // referencing parentTurnId) as much as it would leak a blank reply
    // into the model's own context window. Defaults to "done" so every
    // pre-existing row, and every test that inserts a complete row
    // directly (bypassing the turn machine/logTurn() entirely), keeps
    // reading as finished history with no migration backfill needed.
    status: text("status").notNull().default("done"), // "running" | "done" | "failed" (CHAT-CALM-ERRORS-01b: the engine went away before a reply; readers that skip "running" skip it too)
    // getmaipai/home#130: the turn's structured part (lib/composer.ts's
    // structuredPartForOutcomes()), persisted as JSON text so the reload
    // path (lib/conversationHistory.ts's list()/listConversationTurns())
    // can rebuild the same tool-call part chatModelAdapter.ts builds live
    // from the done event. Null for every prose reply and every row
    // written before this item. Hub-internal, like outcomes/reasoning.
    structuredPart: text("structured_part"),
    // APPROVE-CARD-01: wire.ts's TurnValue.confirm as JSON text, the
    // same "persist the wire shape, rebuild it on reload" pattern
    // structuredPart above already uses - set only on the turn that
    // parked a confirm_needed/consent_needed ask (turnNext.ts's
    // finishTurn() "asked" branch), null for every other row and every
    // row written before this item. Hub-internal, like structuredPart.
    // Unlike structuredPart, this column's own `open` field is NOT
    // trusted verbatim on reload: conversationHistory.ts's
    // listConversationTurns()/list() overwrite it from the
    // conversation's live pending_ask, since nothing ever rewrites a
    // PRIOR row here once its ask resolves.
    confirm: text("confirm"),
  },
  // buildConversationWindow() and maybeRefreshConversationSummary() (step 3)
  // both filter by conversation_id on every model-routed turn - the
  // hottest path in the app (a code review, 2026-09-05, flagged the
  // missing index: a full table scan on every turn as history grows).
  (table) => [
    // AUDIT-PERF-CONV-01: (conversation_id, created_at) replaces the bare conversation_id index (it is that index's prefix, so every
    // lookup by conversation still uses it). The conversation list reads a conversation's count, newest time and newest
    // turn from it without sorting or loading the rows.
    index("conversation_turns_conversation_created_idx").on(table.conversationId, table.createdAt),
    // The judge's own core job scans for `source = 'model' AND
    // judge_status IS NULL` every tick (lib/memoryJudge.ts) - without
    // this, that scan is a full table scan of every turn the household
    // has ever had, not just the still-unjudged ones.
    index("conversation_turns_judge_status_idx").on(table.source, table.judgeStatus),
    // AUDIT-PERF-CONV-01: the history window and the fold read one conversation's finished turns newest or oldest first; this
    // index serves that sort. Those queries order by (created_at, rowid) explicitly, so turns that share one millisecond keep
    // their insertion order (AUDIT-PERF-01 had left this index out until the tie-break existed).
    index("conversation_turns_conversation_status_created_idx").on(table.conversationId, table.status, table.createdAt),
    // AUDIT-PERF-01: the retention and dashboard scans go by time alone.
    index("conversation_turns_created_idx").on(table.createdAt),
    // list()/listConversationTurns()/exportPerson() (conversationHistory.ts)
    // and lib/dashboard.ts's own recentActivity()/turnsPerDay() all filter
    // by person_id - a code review on the dashboard item (2026-09-21)
    // found this was the one column every person-scoped read here
    // already used with no index behind it, same "full table scan on
    // every read" gap the two indexes above were each added to close.
    index("conversation_turns_person_id_idx").on(table.personId),
  ],
);

// ATT-01a: the immutable spec-shaped record for a locally stored upload.
// The bytes live at storage_path below dataDir; the turn and conversation
// references make retention able to remove the file before its owning turn
// is deleted, while owner_person_id keeps the erasure boundary explicit.
// STORE-DELETE-01: the conversation and turn are nullable. A file its
// owner shared outlives them when they are deleted (lib/storage/
// personFiles.ts), and the conversation it arrived in is erased with them.
export const attachments = sqliteTable(
  "attachments",
  {
    id: text("id").primaryKey(),
    ownerPersonId: text("owner_person_id")
      .notNull()
      .references(() => people.id),
    conversationId: text("conversation_id").references(() => conversations.id),
    turnId: text("turn_id").references(() => conversationTurns.id),
    mediaType: text("media_type").notNull(),
    size: integer("size").notNull(),
    sha256: text("sha256").notNull(),
    storagePath: text("storage_path").notNull(),
    retention: text("retention").notNull().default("conversation"),
    provenance: text("provenance").notNull(),
    origin: text("origin").notNull().default("sent"), // MEDIA-PODCASTS-01: sent | fetched (a copy the hub fetched for a media source)
    mediaSourceId: text("media_source_id"), // set when origin is fetched
    // LIBRARY-REVAMP-10, ahead of the spec (the file record has no trash envelope yet, LIBRARY-REVAMP-03): deleted_at set with
    // trash_until set is in the owner's Trash; deleted_at set with trash_until null is a chat-only copy (the Library item was
    // removed for good while a chat still shows the file). Neither is listed, shared or served through the Library.
    deletedAt: text("deleted_at"),
    trashUntil: text("trash_until"),
    // LIBRARY-REVAMP-12, ahead of the spec (`file.name`, LIBRARY-REVAMP-03): the owner's name for the item, or the uploaded file's
    // own name. Null means the Library derives a name from the prompt or title.
    name: text("file_name"),
    createdAt: text("created_at").notNull(),
    hlc: text("hlc").notNull(),
  },
  (table) => [
    index("attachments_trash_until_idx").on(table.trashUntil),
    index("attachments_owner_person_id_idx").on(table.ownerPersonId),
    index("attachments_conversation_id_idx").on(table.conversationId),
    index("attachments_turn_id_idx").on(table.turnId),
    // STORE-SHARE-01's dedupe: a second person's identical bytes become
    // a share pointer to the first arrival's row (lib/shares.ts,
    // lib/attachments.ts's own createAttachment) rather than a second
    // row, so every lookup by digest needs to be fast, not a table scan.
    index("attachments_sha256_idx").on(table.sha256),
  ],
);

// LIBRARY-DEDUP-01 (docs/design/library-2026-10-18.md section 3.16): single-instance storage. One stored blob per
// sha256 (`file_contents`); every owner, chat, collection and share is a row in `file_references`. Bytes go only when the
// last reference is gone. Home-internal bookkeeping, not a synced spec record, so there is no hlc.
export const fileContents = sqliteTable(
  "file_contents",
  {
    sha256: text("sha256").primaryKey(),
    storagePath: text("storage_path").notNull(),
    size: integer("size").notNull(),
    createdAt: text("created_at").notNull(),
  },
  (table) => [index("file_contents_storage_path_idx").on(table.storagePath)],
);

export const fileReferences = sqliteTable(
  "file_references",
  {
    id: text("id").primaryKey(),
    sha256: text("sha256").notNull().references(() => fileContents.sha256),
    fileId: text("file_id").notNull().references(() => attachments.id),
    kind: text("kind").notNull(), // owner | chat | collection | share
    holderId: text("holder_id").notNull(), // person id | conversation id | media item id | share id
    createdAt: text("created_at").notNull(),
  },
  (table) => [
    uniqueIndex("file_references_holder_idx").on(table.fileId, table.kind, table.holderId),
    index("file_references_sha256_idx").on(table.sha256),
  ],
);

// Duplicate blobs the LIBRARY-DEDUP-01 migration folded into one canonical path, waiting for the startup step
// (lib/fileContent.ts reclaimQueuedBlobs) to remove them from disk once the canonical bytes are confirmed.
export const fileBlobRemovals = sqliteTable("file_blob_removals", {
  storagePath: text("storage_path").primaryKey(),
  queuedAt: text("queued_at").notNull(),
});

// STORE-SHARE-01 (spec/schemas/share.schema.json): one pointer record
// granting another person or the household read access to one file
// (`attachments` above, the table backing the spec's `file` shape) -
// never a second file row, never a copy of the bytes. `to` is either the
// literal "household" or a person id; re-sharing is a further row on the
// same file_id with from_person_id set to the re-sharer, never a parent-
// pointer chain (lib/shares.ts's own pruneUnreachableShares recomputes
// which pointers still trace back to the owner after a delete, instead
// of a `parent_share_id` column the spec's own shape has no room for -
// share.schema.json is `.strict()`, additive only for share-link-01).
export const shares = sqliteTable(
  "shares",
  {
    id: text("id").primaryKey(),
    fileId: text("file_id")
      .notNull()
      .references(() => attachments.id),
    fromPersonId: text("from_person_id")
      .notNull()
      .references(() => people.id),
    // "household" or a person id - never validated as an FK at the
    // schema level (sqlite has no partial/conditional FK), checked in
    // lib/shares.ts before every write instead.
    to: text("to").notNull(),
    provenance: text("provenance").notNull(),
    createdAt: text("created_at").notNull(),
    hlc: text("hlc").notNull(),
  },
  (table) => [
    index("shares_file_id_idx").on(table.fileId),
    index("shares_to_idx").on(table.to),
    index("shares_from_person_id_idx").on(table.fromPersonId),
  ],
);

// The chat program's artifact record (spec/schemas/artifact.schema.json):
// one immutable version per row, chained by parentVersion the same way
// conversation_turns chains by parent_turn_id. `artifactKey` and
// `isCurrent` are Home-internal bookkeeping, not part of the synced spec
// shape - the spec record has no mutable "current version" concept (an
// existing version is never edited in place), so the pointer lives here,
// not on the record. `artifactKey` is minted once at version 1 and
// copied onto every later version in the same chain; exactly one row per
// artifactKey has isCurrent true, flipped inside the same write that
// inserts the new version (lib/artifacts.ts's updateArtifact()).
export const artifacts = sqliteTable(
  "artifacts",
  {
    id: text("id").primaryKey(),
    artifactKey: text("artifact_key").notNull(),
    conversationId: text("conversation_id")
      .notNull()
      .references(() => conversations.id),
    turnId: text("turn_id")
      .notNull()
      .references(() => conversationTurns.id),
    kind: text("kind").notNull(),
    title: text("title").notNull(),
    body: text("body").notNull(),
    version: integer("version").notNull(),
    parentVersion: text("parent_version"),
    createdBy: text("created_by")
      .notNull()
      .references(() => people.id),
    provenance: text("provenance").notNull(),
    createdAt: text("created_at").notNull(),
    hlc: text("hlc").notNull(),
    isCurrent: integer("is_current", { mode: "boolean" }).notNull().default(true),
    // MADE-FOR-YOU-01: what made this when nobody was in the chat (a scheduled task); Home-internal like artifactKey, never on the spec record.
    originKind: text("origin_kind"),
    originRef: text("origin_ref"),
  },
  (table) => [
    index("artifacts_artifact_key_idx").on(table.artifactKey),
    index("artifacts_conversation_id_idx").on(table.conversationId),
    index("artifacts_turn_id_idx").on(table.turnId),
    uniqueIndex("artifacts_artifact_key_current_idx").on(table.artifactKey, table.isCurrent).where(sql`is_current = 1`),
  ],
);

// FEED-01: one person's label for one assistant turn. The record is
// person-scoped even when an owner or admin is rating a child's visible
// conversation, so the same turn can carry one independent label per
// household person. The composite unique key makes a later tap update the
// existing label rather than create a second one.
export const replyFeedback = sqliteTable("reply_feedback", {
  id: text("id").primaryKey(),
  turnId: text("turn_id")
    .notNull()
    .references(() => conversationTurns.id),
  personId: text("person_id")
    .notNull()
    .references(() => people.id),
  verdict: text("verdict").notNull(),
  reason: text("reason"),
  // ELEMENTS-ADOPT-02: every reason picked in the "What went wrong?" form
  // (a JSON array of the spec's five values) and the person's own note.
  // The note is private to its writer and leaves with the row: every
  // DELETE FROM reply_feedback (conversation, retention, person) takes it.
  reasons: text("reasons").notNull().default("[]"),
  note: text("note"),
  // CHAT-22: the kinds picked when a person reports a problem with a reply
  // (a JSON array of wrong_fact, refused, unsafe, hurtful, other).
  flagKinds: text("flag_kinds").notNull().default("[]"),
  source: text("source").notNull(),
  createdAt: text("created_at").notNull(),
  hlc: text("hlc").notNull(),
}, (table) => [
  uniqueIndex("reply_feedback_turn_person_unique").on(table.turnId, table.personId),
]);

// The model-provisioning download-job queue (4.11's deferred "download
// queue" gap, spec/llm/README.md): one row per catalog model id a
// household has ever chosen, tracking a real multi-phase job (fetch the
// engine binary if missing, fetch the GGUF, verify both, spawn, run the
// post-load check) so progress survives a browser refresh and a crash
// mid-download resumes rather than restarting silently. Not a spec 3.1
// record type (chapter 3's record table has no download-job entry
// either), the same "hub-internal, revisit for robot parity later" call
// `scheduledJobs` and `conversationTurns` already made.
export const modelDownloadJobs = sqliteTable("model_download_jobs", {
  modelId: text("model_id").primaryKey(),
  status: text("status").notNull(), // queued|downloading_engine|downloading_model|verifying|loading|testing|ready|failed
  phase: text("phase").notNull(),
  completedBytes: integer("completed_bytes").notNull().default(0),
  totalBytes: integer("total_bytes").notNull().default(0),
  error: text("error"),
  postLoadCheck: text("post_load_check"), // JSON: { estimatedBytes, actualBytes, driftPct }
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
});

// ACTIVITY-01b: visible work that has no producer-owned progress table.
// Execution remains in the producer; this row is only its household view.
export const jobs = sqliteTable("jobs", {
  id: text("id").primaryKey(),
  kind: text("kind").notNull(),
  startedBy: text("started_by").notNull(),
  forPerson: text("for_person").references(() => people.id),
  title: text("title").notNull(),
  state: text("state").notNull(),
  progress: text("progress"),
  waitingReason: text("waiting_reason"),
  resultRef: text("result_ref"),
  conversationId: text("conversation_id").references(() => conversations.id),
  companionId: text("companion_id"),
  errorKind: text("error_kind"),
  raw: text("raw"),
  provenance: text("provenance").notNull(),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
}, (table) => [index("jobs_state_kind_idx").on(table.state, table.kind)]);

// PROJECT-RUN-01 (docs/plans/harness-turns-and-projects-2026-09-26.md, "The
// project record and the runner"): a durable row per background project a
// turn started, the same "flatten the nested spec shape into JSON text
// columns" style modelDownloadJobs above uses. Every read and write crosses
// @maipai/spec's generated Project validator (lib/projects/store.ts) so a
// row is always the spec shape, never a second, drifting definition here.
// `person` is denormalized off `provenance.person` (mirrors
// conversationTurns.personId) so a future per-person listing never has to
// parse the provenance JSON to filter - `title` isn't itself a JSON column
// but is still spec-required text, so it gets its own plain column the
// same way `type`/`state` do.
export const projects = sqliteTable("projects", {
  id: text("id").primaryKey(),
  person: text("person")
    .notNull()
    .references(() => people.id),
  type: text("type").notNull(),
  title: text("title").notNull(),
  state: text("state").notNull(), // planned|running|done|failed|cancelled
  plan: text("plan").notNull(), // JSON: ProjectPlan
  steps: text("steps").notNull(), // JSON: StepState[]
  artifacts: text("artifacts").notNull(), // JSON: ProjectArtifact[]
  provenance: text("provenance").notNull(), // JSON: Project["provenance"]
  error: text("error"),
  hlc: text("hlc").notNull(),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
});

// KS-05 (docs/design/knowledge-sources.md, "The shelf"): one row per news
// feed the shelf polls, the spec's Feed shape (spec/gen/ts/feed.ts) with
// its polling state. Package feeds (a feed-list package's feeds.json) and
// feeds an admin added under `news.feeds.<band>` both live here; `band` is
// the audience (child: child only, teen: teen and adult, adult: adult
// only). The items themselves are cache and live in knowledge.db
// (lib/shelf/shelfStore.ts), never here.
export const feeds = sqliteTable(
  "feeds",
  {
    id: text("id").primaryKey(),
    url: text("url").notNull(),
    title: text("title").notNull(),
    publisher: text("publisher").notNull(),
    band: text("band").notNull(), // child|teen|adult
    packageId: text("package_id"), // the feed-list package, null for an admin's own feed
    personId: text("person_id"),
    purpose: text("purpose").notNull().default("news"), // MEDIA-PODCASTS-01: news | podcast
    etag: text("etag"),
    lastModified: text("last_modified"),
    pollIntervalS: integer("poll_interval_s").notNull(),
    nextPollAt: text("next_poll_at").notNull(),
    failCount: integer("fail_count").notNull().default(0),
    quietUntil: text("quiet_until"),
    enabled: integer("enabled", { mode: "boolean" }).notNull().default(true),
    hlc: text("hlc").notNull(),
    provenance: text("provenance").notNull(),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [uniqueIndex("feeds_url_idx").on(table.url), index("feeds_package_id_idx").on(table.packageId)],
);

// Cloned voices (2026-09-04, voice cloning): a household member's own
// uploaded audio sample, usable as `tts.voice_id` the same way a preset
// or community-catalog voice is - Pocket TTS's own `/tts` route accepts
// any http(s) URL for `voice_url` (spec/voice/ts/client.ts), and a URL
// back to this hub's own file-serving route (routes/voice.ts's
// `GET /cloned/:id/file`) satisfies that unchanged, no new mechanism on
// the Pocket TTS side needed. Household-wide visibility, not per-person:
// anyone can select any voice regardless of who found it. Deletion is
// creator or owner/admin only (routes/voice.ts). Not backed up (lib/backup.ts's
// VACUUM INTO only covers hub.db, not files under data/) - a real,
// documented gap, unlike the wake-word models this shares a storage
// shape with: those are re-downloadable, a person's recorded voice is
// not (docs/dev.md).
export const clonedVoices = sqliteTable("cloned_voices", {
  id: text("id").primaryKey(),
  creatorId: text("creator_id")
    .notNull()
    .references(() => people.id),
  label: text("label").notNull(),
  fileName: text("file_name").notNull(),
  mimeType: text("mime_type").notNull(),
  bytes: integer("bytes").notNull(),
  createdAt: text("created_at").notNull(),
  // VOICES-03/04 (HouseholdVoice): the voice's own sampling temperature (0.1 to 2.0) and pitch offset in semitones
  // (-12 to 12); null means the engine default and no shift.
  temperature: real("temperature"),
  pitchSemitones: real("pitch_semitones"),
  transcript: text("transcript"),
  // AUDIO-PARITY-01 V5: provenance of a voice made by "Inspired voice" ("inspired" and how far it was moved); null for a voice made as it is.
  kind: text("kind"),
  inspiredLevel: text("inspired_level"),
  // VOICE-INSPIRED-02: the household voice an Inspired voice was blended with (second source); null when not blended.
  inspiredBaseId: text("inspired_base_id"),
});

export const scheduledJobs = sqliteTable("scheduled_jobs", {
  id: text("id").primaryKey(),
  kind: text("kind").notNull(), // "plugin" | "core"
  packageId: text("package_id").notNull(),
  job: text("job").notNull(),
  personId: text("person_id").references(() => people.id),
  inputs: text("inputs").notNull(),
  when: text("when").notNull(),
  recurring: integer("recurring", { mode: "boolean" }).notNull().default(false),
  nextRunAt: text("next_run_at").notNull(),
  status: text("status").notNull().default("pending"), // "pending" | "done" | "cancelled"
  createdAt: text("created_at").notNull(),
  lastRunAt: text("last_run_at"),
  lastError: text("last_error"),
}, (table) => [index("scheduled_jobs_status_next_run_idx").on(table.status, table.nextRunAt)]);

// The `command` primitive (2026-09-05, the third "Naming: skill, plugin,
// command, connector" item): "when I say X, do Y," authored by a
// household at runtime, not a filesystem package - see lib/commands.ts's
// own header for why this lives here rather than as a spec 3.1 record
// type, the same call scheduledJobs above already made for the identical
// reason. `trigger` is matched exactly (case-insensitive, trimmed, no
// wildcard - the retired turn engine's own matchPattern with no `*`), never
// fuzzy: a command is a deliberate, household-authored phrase, not a
// guess. Unique per household (enforced at the lib layer, not a DB
// constraint, since "unique" here means case-insensitive/trimmed
// equality, which SQLite's own UNIQUE can't express directly).
export const commands = sqliteTable("commands", {
  id: text("id").primaryKey(),
  creatorId: text("creator_id")
    .notNull()
    .references(() => people.id),
  trigger: text("trigger").notNull(),
  minRole: text("min_role").notNull(),
  actionKind: text("action_kind").notNull(), // "reply" | "home_call_service"
  actionData: text("action_data").notNull(), // JSON, shape depends on actionKind
  createdAt: text("created_at").notNull(),
});

// The notification system (2026-09-05), scoped narrowly, the same
// "real, hub-internal, not a spec 3.1 record type" call scheduledJobs
// and commands above already made (see lib/notifications.ts's own
// header for the reasoning and what's deferred - quiet hours, non-hub
// channels, package-declared types). One row per (type, recipient): even
// a household-wide event fans out to one row per person, since read/
// dismiss state (getmaipai/.github/docs/NOTIFICATIONS.md: "to the person
// on every device they are signed into, deduplicated by event id") is
// inherently per-person, never shared.
export const notificationDeliveries = sqliteTable("notification_deliveries", {
  id: text("id").primaryKey(),
  typeId: text("type_id").notNull(),
  recipientId: text("recipient_id")
    .notNull()
    .references(() => people.id),
  text: text("text").notNull(),
  channels: text("channels").notNull(), // JSON string[] - channels actually attempted
  createdAt: text("created_at").notNull(),
  readAt: text("read_at"),
  dismissedAt: text("dismissed_at"),
  // Nullable, most types never set it: which OTHER person this
  // notification is about, when it's about one - distinct from
  // recipientId (who receives it). A code review (2026-09-06) found
  // personLifecycle.ts's applyAgeBandChanges() de-duplicating its own
  // repeat "held, needs a credential" notification by LIKE-matching the
  // rendered display name in `text`, which silently merges two same-
  // named people (no uniqueness constraint on displayName anywhere) and
  // is vulnerable to unescaped LIKE metacharacters in a name. A real
  // column is the fix, not a smarter string match.
  subjectPersonId: text("subject_person_id").references(() => people.id),
  // getmaipai/home#64: which turn a notification is about, when it's
  // about one (memory.updated: the turn the judge just extracted facts
  // from) - the same "a real column, not a text match" call
  // subjectPersonId's own comment already made, for the identical
  // reason: chatMemoryChip.tsx needs to correlate a delivery back to a
  // specific message it's rendering, and matching on rendered `text` is
  // exactly the fragile approach that comment already rejected once. No
  // FK: conversation_turns rows are genuinely deleted (retention,
  // deleteConversationById()), and a notification naming an aged-out
  // turn should stay readable history, not get blocked by a constraint
  // or need its own cascade.
  subjectTurnId: text("subject_turn_id"),
  subjectJobId: text("subject_job_id"),
  // The memory record ids remember()/supersede() actually wrote for
  // that turn (JSON string[], same encoding `channels` above already
  // uses) - chatMemoryChip.tsx's own "Memory updated" link needs real
  // ids to point at (/memory?ids=...), not just the rendered summary
  // text. Nullable: every notification type other than memory.updated
  // leaves this unset.
  memoryIds: text("memory_ids"),
  // A producer supplied durable event identity, unique per recipient.
  // Notification fan-out remains one row per person, while retries across
  // process restarts cannot deliver the same event twice.
  repeatKey: text("repeat_key"),
  // I18N-B1: the values (JSON object of strings) the typed notification was built from; `text` stays the English line.
  // Null on rows written before this column: the bell and the channels show their `text` as it is.
  values: text("values_json"),
  // COMP-03: the companion a task's notice is sent as (sender identity only); null for every other notice.
  senderCompanionId: text("sender_companion_id"),
}, (table) => [uniqueIndex("notification_deliveries_repeat_key_idx").on(table.typeId, table.recipientId, table.repeatKey)]);

export const notificationHolds = sqliteTable("notification_holds", {
  id: text("id").primaryKey(),
  typeId: text("type_id").notNull(),
  recipientId: text("recipient_id").notNull().references(() => people.id, { onDelete: "cascade" }),
  text: text("text").notNull(),
  options: text("options").notNull(),
  deliverAfter: text("deliver_after").notNull(),
  // I18N-B1: the typed values, kept so a held notification renders in the recipient's language when it is released.
  values: text("values_json"),
});

export const webPushDevices = sqliteTable("web_push_devices", {
  id: text("id").primaryKey(),
  personId: text("person_id").notNull().references(() => people.id, { onDelete: "cascade" }),
  deviceId: text("device_id").notNull(),
  endpoint: text("endpoint").notNull(),
  expiresAt: text("expires_at"),
  lastSeenAt: text("last_seen_at").notNull(),
}, (table) => [uniqueIndex("web_push_devices_person_device_idx").on(table.personId, table.deviceId)]);

export const webPushPresence = sqliteTable("web_push_presence", {
  personId: text("person_id").primaryKey().references(() => people.id, { onDelete: "cascade" }),
  seenAt: text("seen_at").notNull(),
});

// SAFETY-ALARM-01: durable alarm state and action audit, with no transcript
// or model output in this path.
export const safetyAlarms = sqliteTable("safety_alarms", {
  id: text("id").primaryKey(),
  sensorId: text("sensor_id").notNull(),
  area: text("area"),
  kind: text("kind").notNull(),
  state: text("state").notNull(),
  startedAt: text("started_at").notNull(),
  updatedAt: text("updated_at").notNull(),
  endedAt: text("ended_at"),
  endedByPersonId: text("ended_by_person_id").references(() => people.id, { onDelete: "set null" }),
  quietedDevices: text("quieted_devices").notNull().default("[]"),
});

// Session F (platform and trust), step 1. Mirrors
// spec/schemas/issue.schema.json: the Health/Repairs surface's backing
// store. Upserted on `(source, key)` by lib/issues.ts's raiseIssue() -
// enforced there, not by a DB UNIQUE constraint, since an upsert needs to
// preserve the original `created_at` while refreshing everything else,
// which a plain `ON CONFLICT` can't express without also naming every
// column to keep.
export const issues = sqliteTable("issues", {
  id: text("id").primaryKey(),
  source: text("source").notNull(),
  key: text("key").notNull(),
  severity: text("severity").notNull(), // "info" | "warning" | "error"
  title: text("title").notNull(),
  detail: text("detail").notNull(),
  fix: text("fix"), // JSON: { label, action } | null
  learnMore: text("learn_more"),
  createdAt: text("created_at").notNull(),
  resolvedAt: text("resolved_at"),
  dismissedAt: text("dismissed_at"),
  hlc: text("hlc").notNull(),
});

// Admin-authored status page records. The maintenance status is derived
// from starts_at, ends_at, cancelled_at at read time and is never stored.
export const statusNotes = sqliteTable("status_notes", {
  id: text("id").primaryKey(),
  body: text("body").notNull(),
  postedBy: text("posted_by").notNull(),
  postedAt: text("posted_at").notNull(),
  expiresAt: text("expires_at"),
  clearedAt: text("cleared_at"),
  clearedBy: text("cleared_by"),
  hlc: text("hlc").notNull(),
});

export const maintenanceWindows = sqliteTable("maintenance_windows", {
  id: text("id").primaryKey(),
  title: text("title").notNull(),
  description: text("description").notNull().default(""),
  components: text("components").notNull(),
  startsAt: text("starts_at").notNull(),
  endsAt: text("ends_at").notNull(),
  rrule: text("rrule"),
  until: text("until"),
  cancelledAt: text("cancelled_at"),
  createdBy: text("created_by").notNull(),
  createdAt: text("created_at").notNull(),
  hlc: text("hlc").notNull(),
});

// STATUS-C2: append-only state changes behind the public uptime strips.
export const statusEvents = sqliteTable("status_events", {
  id: text("id").primaryKey(),
  component: text("component").$type<StatusComponent>().notNull(),
  state: text("state", { enum: ["operational", "degraded", "outage", "maintenance"] }).notNull(),
  at: text("at").notNull(),
  source: text("source", { enum: ["sample", "boot_gap", "maintenance"] }).notNull(),
  detail: text("detail"),
  hlc: text("hlc").notNull(),
}, (table) => [index("status_events_component_at_idx").on(table.component, table.at)]);

// A single heartbeat lets boot distinguish a clean restart from a gap.
export const statusHeartbeat = sqliteTable("status_heartbeat", {
  id: integer("id").primaryKey(),
  lastSeenAt: text("last_seen_at").notNull(),
});

// --- Session D: packages and the store ------------------------------
//
// One row per bundled/installed package, tracking bronze's "a smoke
// failure leaves the package installed but status: disabled" rule
// (docs/PACKAGES.md, session-d-packages-and-store.md step 1). A package
// with no row here is assumed "enabled" and never smoke-tested yet -
// lib/smoke.ts's own runSmoke() is what creates the first row. Not a
// spec 3.1 record type: purely a hub-local operational fact about a
// package the way scheduledJobs/commands already are for their own
// features, not household data that syncs to the robot.
export const packageStatus = sqliteTable("package_status", {
  packageId: text("package_id").primaryKey(),
  status: text("status").notNull().default("enabled"), // "enabled" | "disabled"
  lastSmokeAt: text("last_smoke_at"),
  smokeOk: integer("smoke_ok", { mode: "boolean" }),
  smokeMessage: text("smoke_message"),
});

// Session F, step 5 (trust on the LAN). Who this hub is, independent of
// how you reached it - lib/hubIdentity.ts's own header has the reasoning
// (a client must be able to tell "the hub, via this LAN IP" from "some
// other machine that happens to answer on this address"). A single row
// (id is always the literal string "hub"), not the household settings
// store: `instance_id` must never be user-editable through a generic PUT
// /api/settings the way a household's own preferences are - rotating it
// would sign out every device that has it cached, and nothing about
// identity belongs in a registry meant for "the household's own
// preferences." Hub-internal, like scheduledJobs/commands/
// notificationDeliveries above, not a spec 3.1 record type.
export const hubIdentity = sqliteTable("hub_identity", {
  id: text("id").primaryKey(),
  instanceId: text("instance_id").notNull(),
  name: text("name").notNull(),
  createdAt: text("created_at").notNull(),
});

// Session F, step 5. lib/hubEndpoints.ts's admin-managed address book
// rows (Admin -> Server -> Addresses, ported from the archived legacy
// hub) - detected LAN/Tailscale addresses are computed at read time, not
// stored; only rows an admin typed in live here. Hub-internal, the same
// reasoning hubIdentity above gives.
export const hubEndpoints = sqliteTable("hub_endpoints", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  url: text("url").notNull(),
  kind: text("kind").notNull(), // "lan" | "overlay" | "public"
  priority: integer("priority").notNull(),
  enabled: integer("enabled", { mode: "boolean" }).notNull().default(true),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
});

// --- Session F, step 6: passkeys, device tokens, Quick Connect, sessions ---
//
// Mirrors spec/schemas/device.schema.json - a Device row is created the
// first time a device token is minted for it (lib/deviceTokens.ts), and
// deleting it revokes every token pointing at it. capabilities and
// watermarks are stored as JSON text (sqlite has no array/object column);
// lib/devices.ts is the only place that (de)serializes them.
export const devices = sqliteTable("devices", {
  offlineScope: text("offline_scope").notNull().default("[]"), // JSON: media.offline, offline.records
  id: text("id").primaryKey(),
  kind: text("kind").notNull(), // "robot" | "pod" | "tv" | "phone" | "desktop" | "browser"
  name: text("name").notNull(),
  area: text("area"),
  // Optional http/https address of the device's own server dashboard (lib/dashboardUrl.ts validates every write). Home-local: not in the spec device record.
  dashboardUrl: text("dashboard_url"),
  capabilities: text("capabilities").notNull().default("[]"), // Pairing/admin grants, JSON string[]
  reportedCapabilities: text("reported_capabilities"), // Untrusted body metadata; null until reported
  personId: text("person_id")
    .notNull()
    .references(() => people.id),
  watermarks: text("watermarks").notNull().default("{}"), // JSON object
  lastSeenAt: text("last_seen_at"),
  offlineNotifiedAt: text("offline_notified_at"),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
  hlc: text("hlc").notNull(),
});

// ROBOT-CHANNEL-01: hub-to-device commands are durable for 24 hours so a
// disconnected robot can resume from its Last-Event-Id. The wire HLC is
// encoded in the stable command id; only the spec payload is stored here.
export const deviceCommands = sqliteTable("device_commands", {
  id: text("id").primaryKey(),
  deviceId: text("device_id")
    .notNull()
    .references(() => devices.id, { onDelete: "cascade" }),
  kind: text("kind").notNull(),
  payload: text("payload").notNull(),
  issuedAt: text("issued_at").notNull(),
  expiresAt: text("expires_at"), // null on rows queued before the column: the kind's default life applies
  deliveredAt: text("delivered_at"),
  ackedAt: text("acked_at"),
}, (table) => [index("device_commands_device_delivered_idx").on(table.deviceId, table.deliveredAt)]);

// INITIATIVE-01: the robot-offer queue. The record shape is the spec's
// RobotOffer (id, person_id, tier, text, expires_at, provenance, hlc); the
// rest is the hub's own delivery bookkeeping. `state` is one of queued, sent,
// snoozed, accepted, declined, ignored, expired. `text` is the prepared
// content, spoken only after a spoken acceptance and through the output gate.
export const robotOffers = sqliteTable("robot_offers", {
  id: text("id").primaryKey(),
  personId: text("person_id").notNull().references(() => people.id, { onDelete: "cascade" }),
  tier: integer("tier").notNull(),
  text: text("text").notNull(),
  nonPersonalLine: text("non_personal_line").notNull(),
  provenance: text("provenance").notNull(),
  hlc: text("hlc").notNull(),
  expiresAt: text("expires_at").notNull(),
  state: text("state").notNull(),
  deviceId: text("device_id").references(() => devices.id, { onDelete: "set null" }),
  createdAt: text("created_at").notNull(),
  sentAt: text("sent_at"),
  closedAt: text("closed_at"),
  snoozedUntil: text("snoozed_until"),
  turnId: text("turn_id"),
  centreNotifiedAt: text("centre_notified_at"),
});

// Talk timing step 4: one row per addressed-gate decision. Numbers and reason codes only: no audio, no words, so nothing a
// television or side talk said is kept. `label` is set from the next few seconds. `tuned` false means a reset dropped it
// from the tuner (the counts keep it). Rows older than 30 days are deleted.
export const robotAddressedDecisions = sqliteTable("robot_addressed_decisions", {
  id: text("id").primaryKey(),
  deviceId: text("device_id").notNull(),
  at: text("at").notNull(),
  step: text("step").notNull(),
  reason: text("reason").notNull(),
  cues: text("cues", { mode: "json" }).$type<string[]>().notNull(),
  judged: integer("judged", { mode: "boolean" }).notNull(),
  judgeStyle: text("judge_style"),
  judgeCouldBe: text("judge_could_be"),
  judgeNameUse: text("judge_name_use"),
  decisionMs: integer("decision_ms").notNull(),
  followUpMs: integer("follow_up_ms").notNull(),
  label: text("label"),
  labelAt: text("label_at"),
  tuned: integer("tuned", { mode: "boolean" }).notNull().default(true),
  provenance: text("provenance").notNull(),
  hlc: text("hlc").notNull(),
}, (t) => [index("robot_addressed_decisions_device_idx").on(t.deviceId, t.at)]);

// NOTICE-01: one-time robot speech queue, with declared notification fallback.
export const robotNotices = sqliteTable("robot_notices", {
  id: text("id").primaryKey(),
  deviceId: text("device_id").notNull().references(() => devices.id, { onDelete: "cascade" }),
  kind: text("kind").notNull(),
  facts: text("facts", { mode: "json" }).$type<Record<string, string | number | boolean>>().notNull(),
  severity: text("severity").notNull(),
  dedupeKey: text("dedupe_key").notNull(),
  aboutSelf: integer("about_self", { mode: "boolean" }).notNull(),
  typeId: text("type_id").notNull(),
  expiresAt: text("expires_at").notNull(),
  fallbackAt: text("fallback_at").notNull(),
  retryAfter: text("retry_after"),
  state: text("state").notNull(),
  createdAt: text("created_at").notNull(),
  closedAt: text("closed_at"),
}, (t) => [index("robot_notices_device_key_idx").on(t.deviceId, t.dedupeKey)]);

// PROACT-03: what each robot said first, one row per telling the robot confirmed. It is the one "already told" memory
// for every speak-first source (survives a restart), the last-8 opener list, and the "What it told you today" list.
// It stores a yes or no for "someone was in view", never who (rule R1). Kept 7 days.
export const proactiveItems = sqliteTable("proactive_items", {
  id: text("id").primaryKey(),
  deviceId: text("device_id").notNull().references(() => devices.id, { onDelete: "cascade" }),
  source: text("source").notNull(),
  fingerprint: text("fingerprint").notNull(),
  stateKey: text("state_key").notNull(),
  tier: integer("tier").notNull(),
  telling: text("telling").notNull(),
  intent: text("intent").notNull(),
  opener: text("opener").notNull(),
  precursor: text("precursor").notNull().default("none"),
  label: text("label").notNull(),
  heard: integer("heard", { mode: "boolean" }).notNull(),
  saidAt: text("said_at").notNull(),
  acknowledgedAt: text("acknowledged_at"),
  dismissedAt: text("dismissed_at"),
}, (t) => [index("proactive_items_device_fp_idx").on(t.deviceId, t.fingerprint), index("proactive_items_said_idx").on(t.saidAt)]);

// ROBOT-CARD-01: the latest robot-reported state is a hub-local
// projection, deliberately separate from the synced Device record.
export const deviceStates = sqliteTable("device_states", {
  deviceId: text("device_id")
    .primaryKey()
    .references(() => devices.id, { onDelete: "cascade" }),
  // Null on a screen's row, which holds only `media` (HANDOFF-01); a robot's frame always sets all three.
  activity: text("activity"),
  muted: integer("muted", { mode: "boolean" }),
  tracking: integer("tracking", { mode: "boolean" }),
  // HANDOFF-01: what this screen is playing ({media_id, position_s, playing, updated_at}); gone after 10 minutes, never in a backup.
  media: text("media", { mode: "json" }).$type<MediaPresence>(),
  onBattery: integer("on_battery", { mode: "boolean" }),
  batteryLevel: real("battery_level"),
  daemonVersion: text("daemon_version"),
  // ROBOT-UPDATES-01: the MaiPai app version the robot runs (spec-v0.1.57).
  appVersion: text("app_version"),
  motion: text("motion"),
  putDownCount: integer("put_down_count"),
  // spec-v0.1.147: motor and thermal health, null until the robot reports them.
  motorsLatched: text("motors_latched", { mode: "json" }).$type<string[]>(),
  motorsStuck: integer("motors_stuck", { mode: "boolean" }),
  // spec-v0.1.151: the robot's motor reboot offer, and the motors in it an adult has already answered (yes or no).
  // The answered list is pruned to the current offer on every frame, so a later, new offer is asked again.
  motorsRebootOffer: text("motors_reboot_offer", { mode: "json" }).$type<string[]>(),
  motorsRebootAnswered: text("motors_reboot_answered", { mode: "json" }).$type<string[]>(),
  thermal: text("thermal", { mode: "json" }).$type<NonNullable<RobotStateFrame["thermal"]>>(),
  // MOOD-01 (spec-v0.1.589): the care mood the robot last reported, kept until it reports another.
  mood: text("mood", { mode: "json" }).$type<NonNullable<RobotStateFrame["mood"]>>(),
  reportedAt: text("reported_at").notNull(),
});

// ROBOT-HIST-01: what each robot reported over time (lib/robotStatusHistory.ts). One row when something changes (online, power,
// health, sleep, version), one sample every five minutes, and one row when it goes quiet. Rows older than 30 days are dropped.
// Telemetry like device_states: hub-local, never synced, no address or network name.
export const robotStatusHistory = sqliteTable("robot_status_history", {
  id: text("id").primaryKey(),
  deviceId: text("device_id").notNull().references(() => devices.id, { onDelete: "cascade" }),
  at: text("at").notNull(),
  // The last time a report matching this row arrived; the newest row's value is the robot's last seen time across a restart.
  seenUntil: text("seen_until").notNull(),
  kind: text("kind").$type<"online" | "offline" | "change" | "sample">().notNull(),
  online: integer("online", { mode: "boolean" }).notNull(),
  powerState: text("power_state").$type<"plugged" | "battery" | "low" | "unknown">(),
  volts: real("volts"),
  powerLow: integer("power_low", { mode: "boolean" }),
  batteryLevel: real("battery_level"),
  healthState: text("health_state").$type<"ok" | "warn" | "failed" | "unknown">(),
  healthNote: text("health_note"),
  activity: text("activity"),
  agentVersion: text("agent_version"),
  firmwareVersion: text("firmware_version"),
  // ROBOT-PULSE-01: from the robot's pulse. Whether it is on its dock is stored, never the room (place memory P2).
  posture: text("posture").$type<"upright" | "tilted" | "on_side" | "held" | "falling">(),
  docked: integer("docked", { mode: "boolean" }),
  signal: text("signal").$type<"strong" | "medium" | "weak">(),
  powerCritical: integer("power_critical", { mode: "boolean" }),
  // On an offline row: why, from the last pulse (a last gasp reason, battery_flat, lost_wifi or unknown).
  reason: text("reason"),
}, (table) => [index("robot_status_history_device_at_idx").on(table.deviceId, table.at)]);

// ROBOT-PULSE-01: one row per robot per finished day, kept a year after the 30 days of history rows are gone.
export const robotStatusDaily = sqliteTable("robot_status_daily", {
  deviceId: text("device_id").notNull().references(() => devices.id, { onDelete: "cascade" }),
  day: text("day").notNull(),
  minBattery: real("min_battery"),
  maxBattery: real("max_battery"),
  onlineMinutes: integer("online_minutes").notNull(),
  incidents: integer("incidents").notNull(),
}, (table) => [primaryKey({ columns: [table.deviceId, table.day] })]);

// Long-lived per-device credentials (lib/deviceTokens.ts, ported from the
// archived legacy hub's deviceToken.ts, principle 8): a native/TV client
// trades one of these for a session cookie on whichever address answers,
// so a change of address doesn't look like a sign-out. Never the raw
// token at rest, only its hash - the same "returned exactly once" shape
// sessions.tokenHash already uses.
export const deviceTokens = sqliteTable("device_tokens", {
  id: text("id").primaryKey(),
  deviceId: text("device_id")
    .notNull()
    .references(() => devices.id),
  personId: text("person_id")
    .notNull()
    .references(() => people.id),
  tokenHash: text("token_hash").notNull().unique(),
  expiresAt: text("expires_at").notNull(),
  lastSeenAt: text("last_seen_at"),
  lastSeenUrl: text("last_seen_url"),
  createdAt: text("created_at").notNull(),
});

// ROBOT-DEVICE-01 (bot/docs/dev/design-reachy-mini-2026-09-27.md section
// 10): the rotated SSH credential for a paired robot, one row per
// device. `passwordEncrypted` is AES-256-GCM via lib/secrets.ts
// (CLAUDE.md > Credentials and secrets: "any reversible secret the app
// stores... is encrypted with the keystore"), the same treatment
// totpSecrets.secretEncrypted already gets. The vendor's own published
// default is never stored anywhere - only the password this hub itself
// generated and rotated to.
//
// `host`, and no FK on `deviceId` (added 2026-09-28, a code review): a
// code review found this keyed by `deviceId` alone, cascade-deleted the
// device row deliberately outlives the device. The SSH host key, rather
// than an address that DHCP can reuse, is the same-unit signal. deviceId
// is informational only (which device most recently held this credential),
// never an enforced foreign key; deleteDevice() does not clear this table.
export const robotCredentials = sqliteTable("robot_credentials", {
  deviceId: text("device_id").primaryKey(),
  host: text("host").notNull(),
  sshHostKey: text("ssh_host_key"),
  sshUsername: text("ssh_username").notNull(),
  passwordEncrypted: text("password_encrypted").notNull(),
  rotatedAt: text("rotated_at").notNull(),
});

// A record that an admin revealed a robot's saved SSH password. Carries the actor's role,
// never a person id, and never the secret (RULES 6a, same shape as settings_changes).
export const robotPasswordReveals = sqliteTable("robot_password_reveals", {
  id: text("id").primaryKey(),
  deviceId: text("device_id").notNull(),
  actorRole: text("actor_role").notNull(),
  at: text("at").notNull(),
});

// WebAuthn credentials (lib/passkeys.ts, @simplewebauthn/server). A
// person can register several (a phone's platform authenticator, a
// security key), so this is one row per credential, not per person -
// unlike person_credentials above, which is the single PIN/password hash.
// publicKey is a base64url-encoded COSE public key (never a private key -
// WebAuthn's whole point is the private key never leaves the
// authenticator); counter guards against a cloned authenticator replaying
// an old assertion.
export const passkeyCredentials = sqliteTable("passkey_credentials", {
  id: text("id").primaryKey(), // the credential id itself (base64url), not a minted id
  personId: text("person_id")
    .notNull()
    .references(() => people.id),
  publicKey: text("public_key").notNull(), // base64url COSE key
  counter: integer("counter").notNull().default(0),
  transports: text("transports").notNull().default("[]"), // JSON string[]
  deviceType: text("device_type").notNull(), // "singleDevice" | "multiDevice"
  backedUp: integer("backed_up", { mode: "boolean" }).notNull().default(false),
  name: text("name").notNull(), // "iPhone Face ID", chosen at registration
  createdAt: text("created_at").notNull(),
  lastUsedAt: text("last_used_at"),
});

// TOTP (lib/totp.ts, `otpauth`), optional for owner and admin only (4.1).
// One row per person, like person_credentials - a person has at most one
// TOTP secret. `secret` is AES-256-GCM-encrypted via lib/secrets.ts
// (CLAUDE.md > Credentials and secrets: "any reversible secret the app
// stores... is encrypted with the keystore"), the same treatment
// householdCa.ts's private keys got after a code review found them
// plaintext (step 5) - this file starts from that lesson rather than
// repeating it. `enabled` stays false until the person proves they can
// generate a real code with it (enrollment isn't complete on secret
// creation alone, or a person who never finished scanning the QR would
// get locked out of their own account on their next sign-in).
export const totpSecrets = sqliteTable("totp_secrets", {
  personId: text("person_id")
    .primaryKey()
    .references(() => people.id),
  secretEncrypted: text("secret_encrypted").notNull(),
  enabled: integer("enabled", { mode: "boolean" }).notNull().default(false),
  // A code review (2026-09-06) found verifyTotp() stateless - a valid
  // code stays valid for its whole ~90s window (30s step, +/-1 step
  // tolerance) and could be replayed any number of times within it. The
  // last successfully-used 30s-period counter, so a step is accepted at
  // most once - the standard TOTP anti-replay measure (RFC 6238 section
  // 5.2's own recommendation).
  lastUsedStep: integer("last_used_step"),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
});

// FACE-01: mirrors spec/schemas/biometric-print.schema.json. One row per
// accepted enrollment sample (a coverage-grid enrollment makes several:
// frontal, left, right, up, down), never one row per person with an array
// inside it, so a single bad sample can be revoked without touching the
// rest. Enrollment is always hub-owned (CLAUDE.md-level product decision,
// 2026-09-28): a bot or browser capture surface sends the embedding here,
// it never creates its own print. embeddingEncrypted is AES-256-GCM via
// lib/secrets.ts (the reversible module, not lib/secret.ts's one-way
// hash - matching needs the plaintext vector back), holding the
// JSON-stringified number[]; modelId/modelSha256 let a matcher refuse a
// foreign-model print outright instead of comparing incompatible
// embedding spaces. Tombstoned on person deletion (deletedAt set,
// embeddingEncrypted scrubbed to NULL), never hard-deleted, the same
// shape memory_records uses and for the same reason: the print's
// metadata (which modality, when consented, by whom) stays as evidence
// consent existed even after the biometric data itself is gone. See
// personLifecycle.ts's erasePersonData() and
// tests/people.test.ts's schema-walking erasure test, which excludes
// this table by name for exactly that reason.
export const biometricPrints = sqliteTable(
  "biometric_prints",
  {
    id: text("id").primaryKey(),
    // PERCEPT-28: nullable because a performer print has no people row to point at - the public figure's stable
    // `person-...` id lives in subjectId instead, and this column stays NULL for them.
    personId: text("person_id").references(() => people.id),
    // PERCEPT-07/28: whose world this print lives in - "household" (the default, so every row written before this existed keeps its meaning),
    // "met_at_home" or "performer". Every household reader filters on it; a robot must never receive a performer print.
    subjectKind: text("subject_kind").notNull().default("household"),
    // The name the companion says when it recognizes this subject. Required for a performer, unset otherwise.
    subjectName: text("subject_name"),
    // A performer's own stable `person-...` id. Never a people row, which is why personId can be NULL beside it.
    subjectId: text("subject_id"),
    modality: text("modality").notNull(), // "face" | "voice"
    modelId: text("model_id").notNull(),
    modelSha256: text("model_sha256").notNull(),
    dim: integer("dim").notNull(),
    embeddingEncrypted: text("embedding_encrypted"), // NULL once tombstoned
    capturedBy: text("captured_by"), // device/session that captured the sample, nullable
    // PERCEPT-62: for a met-at-home print, the companion whose bot met them; only that companion ever matches it. Null for household prints.
    companionId: text("companion_id"),
    consentAt: text("consent_at").notNull(),
    consentedByPersonId: text("consented_by_person_id")
      .notNull()
      .references(() => people.id),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
    deletedAt: text("deleted_at"),
    hlc: text("hlc").notNull(),
  },
  (table) => [index("biometric_prints_person_id_idx").on(table.personId)],
);

// PLACE-03: place memory (docs/design/place-memory-2026-12-15.md, RULES.md "Place memory"). A room is an entities row (kind place,
// place_kind area); these two tables hang off it. Fingerprints and everything that names a thing are encrypted at rest (P2); the plain
// columns are numbers and a class, never a word. Deleting is a real delete (P6), so there is no tombstone.
export const placeViews = sqliteTable(
  "place_views",
  {
    id: text("id").primaryKey(),
    placeId: text("place_id").notNull(),
    yawDeg: real("yaw_deg").notNull(),
    pitchDeg: real("pitch_deg").notNull(),
    light: text("light").notNull(), // "dark" | "dim" | "bright"
    modelId: text("model_id").notNull(),
    modelSha256: text("model_sha256").notNull(),
    dim: integer("dim").notNull(),
    embeddingEncrypted: text("embedding_encrypted").notNull(),
    source: text("source").notNull(),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
    hlc: text("hlc").notNull(),
  },
  (table) => [index("place_views_place_id_idx").on(table.placeId)],
);

export const placeLandmarks = sqliteTable(
  "place_landmarks",
  {
    id: text("id").primaryKey(),
    placeId: text("place_id").notNull(),
    thingId: text("thing_id"),
    class: text("class").notNull(),
    bearingDeg: real("bearing_deg").notNull(),
    stability: real("stability").notNull(),
    distinctiveness: real("distinctiveness").notNull(),
    timesSeen: integer("times_seen").notNull(),
    timesMissed: integer("times_missed").notNull(),
    firstSeenAt: text("first_seen_at").notNull(),
    lastSeenAt: text("last_seen_at").notNull(),
    // JSON of { label, brand, model, color, text, fingerprint, guesses }, encrypted.
    detailEncrypted: text("detail_encrypted").notNull(),
    source: text("source").notNull(),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
    hlc: text("hlc").notNull(),
  },
  (table) => [index("place_landmarks_place_id_idx").on(table.placeId)],
);

// PERCEPT-19 (rules I2, I4): things the household showed Home. What names a thing and its fingerprint are encrypted at rest; no
// picture is kept, and forgetting one is a real delete.
export const thingMemory = sqliteTable("thing_memory", {
  id: text("id").primaryKey(),
  // PERCEPT-62: the companion this was taught to. A thing is only ever matched for that companion; null is the household's own (no companion).
  companionId: text("companion_id"),
  // JSON of { kind, brand, model, facts, provenance }, encrypted.
  detailEncrypted: text("detail_encrypted").notNull(),
  embeddingEncrypted: text("embedding_encrypted").notNull(),
  modelId: text("model_id").notNull(),
  modelSha256: text("model_sha256").notNull(),
  dim: integer("dim").notNull(),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
  hlc: text("hlc").notNull(),
});

// PM-L2 (rule I22): a guess about what a named adult likes. The thing and where it was seen are encrypted; the dates are plain so expiry and
// the once-a-day question never decrypt anything. Deleted for real on forget, on a no, and 30 days after it was first kept.
export const inferredLikes = sqliteTable("inferred_likes", {
  id: text("id").primaryKey(),
  personId: text("person_id").notNull().references(() => people.id),
  // JSON of { thing, key, seen }, encrypted. `key` is the lowercase thing, so a repeat sighting finds its record.
  payloadEncrypted: text("payload_encrypted").notNull(),
  // "inferred" while it is a guess, "declined" after a no (the thing is not kept again for 30 days).
  state: text("state").notNull().default("inferred"),
  firstKeptAt: text("first_kept_at").notNull(),
  lastAskedAt: text("last_asked_at"),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
  deletedAt: text("deleted_at"),
  hlc: text("hlc").notNull(),
}, (table) => [index("inferred_likes_person_idx").on(table.personId)]);

// CL-URGENT (continual learning phase 3, rule I15): the admin log of urgent events. One row per event, with its evidence as words and numbers only
// (kind, cue score, look result, threshold, who was present by role, what was done and when, who was told). Never a frame, audio or transcript.
export const urgentEvents = sqliteTable("urgent_events", {
  id: text("id").primaryKey(),
  kind: text("kind").notNull(),
  // awaiting_look | active | resolved
  state: text("state").notNull(),
  subjectPersonId: text("subject_person_id"),
  deviceId: text("device_id"),
  area: text("area").notNull().default(""),
  contextKey: text("context_key").notNull(),
  evidence: text("evidence").notNull(),
  notifyCount: integer("notify_count").notNull().default(0),
  lastNotifyAtMs: integer("last_notify_at_ms"),
  firstCueAtMs: integer("first_cue_at_ms").notNull(),
  lastCueAtMs: integer("last_cue_at_ms").notNull(),
  falseAlarmAt: text("false_alarm_at"),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
}, (table) => [index("urgent_events_kind_idx").on(table.kind, table.lastCueAtMs)]);

// A context is a kind, an age band and a part of the day. Each three false alarms in it raise its notify threshold by 0.1 (ceiling 0.8).
export const urgentContexts = sqliteTable("urgent_contexts", {
  contextKey: text("context_key").primaryKey(),
  falseAlarms: integer("false_alarms").notNull().default(0),
  updatedAt: text("updated_at").notNull(),
});

// What an adult may change per kind: off (only where the catalog allows), the level, the recipients, a threshold raise (at most 0.1).
export const urgentKindConfig = sqliteTable("urgent_kind_config", {
  kind: text("kind").primaryKey(),
  enabled: integer("enabled", { mode: "boolean" }).notNull().default(true),
  level: text("level"),
  recipients: text("recipients"),
  thresholdRaise: real("threshold_raise").notNull().default(0),
  updatedAt: text("updated_at").notNull(),
});

// --- Session F, step 7: entities, relationships, grants, approvals ---
//
// Mirrors spec/schemas/entity.schema.json. aliases is JSON text (sqlite
// has no array column); lib/entities.ts is the only place that
// (de)serializes it.
export const entities = sqliteTable("entities", {
  id: text("id").primaryKey(),
  kind: text("kind").notNull(), // "person" | "pet" | "place" | "organization" | "thing"
  name: text("name").notNull(),
  aliases: text("aliases").notNull().default("[]"), // JSON string[]
  description: text("description"),
  placeKind: text("place_kind"), // "map" | "area" | null
  geo: text("geo"), // nullable JSON geo object; only map places carry coordinates
  parentId: text("parent_id"),
  accountPersonId: text("account_person_id").references(() => people.id),
  source: text("source").notNull(), // "hub" | "local" | "imported" | "inferred"
  confirmedByPersonId: text("confirmed_by_person_id").references(() => people.id),
  // Step 3a: when the confirm transition ran (inferred -> local).
  confirmedAt: text("confirmed_at"),
  scope: text("scope").notNull().default("household"), // "household" | "person"
  person: text("person").references(() => people.id),
  sensitive: integer("sensitive", { mode: "boolean" }).notNull().default(false),
  // ASK-01: how to refer to the entity, in the household's own words
  // ("she/her"), set from the person's answer or their own usage.
  pronouns: text("pronouns"),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
  deletedAt: text("deleted_at"),
  hlc: text("hlc").notNull(),
}, (table) => [
  // #111: one entity per household member - a person entity with a given
  // account_person_id is unique while live. Soft-deleted rows are excluded
  // so a member can be deleted and later re-created.
  uniqueIndex("entities_account_person_id_unique")
    .on(table.accountPersonId)
    .where(sql`account_person_id IS NOT NULL AND deleted_at IS NULL`),
]);

// ASK-01: mirrors spec/schemas/open-question.schema.json. A question
// the hub wants to ask one person, not necessarily now and not
// necessarily on the conversation that raised it (the judge's own
// question about an unconfirmed inference, AGE-01's relay, CRED-01's
// clarification). Keyed by person: asked once at the end of that
// person's next reply on any conversation, then answered, declined or
// expired. The pending ask (conversations.pending_ask) is the other
// slot: consumed by the very next utterance on one conversation.
export const openQuestions = sqliteTable("open_questions", {
  id: text("id").primaryKey(),
  person: text("person")
    .notNull()
    .references(() => people.id),
  conversationId: text("conversation_id"),
  kind: text("kind").notNull(), // "who" | "clarify_fact" | "relay" | "thread" (NAT-07b: a record of an offered pick-up thread, subject_id = the memory id, written already "asked")
  text: text("text").notNull(),
  subjectId: text("subject_id"),
  status: text("status").notNull().default("pending"), // "pending" | "asked" | "answered" | "declined" | "expired"
  source: text("source").notNull(),
  createdAt: text("created_at").notNull(),
  askedAt: text("asked_at"),
  resolvedAt: text("resolved_at"),
  hlc: text("hlc").notNull(),
});

// CONS-01: a reply constraint applies to one conversation until it is
// cleared. The engine writes these from the deterministic parser and later
// readers use the kind-specific values to shape and guard a reply.
export const replyConstraints = sqliteTable("reply_constraints", {
  id: text("id").primaryKey(),
  conversationId: text("conversation_id").notNull(),
  person: text("person").references(() => people.id),
  kind: text("kind").notNull(),
  value: text("value").notNull(),
  setAt: text("set_at").notNull(),
  setByTurn: text("set_by_turn"),
  hlc: text("hlc").notNull(),
}, (table) => [index("reply_constraints_conversation_idx").on(table.conversationId)]);

// Mirrors spec/schemas/relationship.schema.json. evidence is JSON text,
// same reason entities.aliases is.
export const relationships = sqliteTable("relationships", {
  id: text("id").primaryKey(),
  type: text("type").notNull(),
  fromId: text("from_id")
    .notNull()
    .references(() => entities.id),
  toId: text("to_id")
    .notNull()
    .references(() => entities.id),
  status: text("status").notNull(),
  validFrom: text("valid_from"),
  validTo: text("valid_to"),
  expiredAt: text("expired_at"),
  source: text("source").notNull(), // "stated" | "imported" | "inferred"
  statedByPersonId: text("stated_by_person_id").references(() => people.id),
  confidence: real("confidence"),
  confirmedByPersonId: text("confirmed_by_person_id").references(() => people.id),
  // Step 3a: when the confirm transition ran (inferred -> stated).
  confirmedAt: text("confirmed_at"),
  evidence: text("evidence").notNull().default("[]"), // JSON string[]
  scope: text("scope").notNull().default("person"), // "household" | "person"
  person: text("person").references(() => people.id),
  sensitive: integer("sensitive", { mode: "boolean" }).notNull().default(false),
  note: text("note"),
  called: text("called"),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
  deletedAt: text("deleted_at"),
  hlc: text("hlc").notNull(),
});

// Mirrors spec/schemas/grant.schema.json. Deliberately its own table, not
// a shared "edges" table with relationships - the schema's own header
// explains why: a Grant is never inferred, and mixing this store with
// one that can be is how an inference bug becomes a privilege
// escalation.
export const grants = sqliteTable("grants", {
  id: text("id").primaryKey(),
  person: text("person")
    .notNull()
    .references(() => people.id),
  action: text("action").notNull(),
  effect: text("effect").notNull(), // "allow" | "deny"
  validFrom: text("valid_from"),
  validTo: text("valid_to"),
  grantedByPersonId: text("granted_by_person_id")
    .notNull()
    .references(() => people.id),
  reason: text("reason"),
  acknowledgedAt: text("acknowledged_at"),
  acknowledgedByPersonId: text("acknowledged_by_person_id").references(() => people.id),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
  deletedAt: text("deleted_at"),
  hlc: text("hlc").notNull(),
});

// Hub-internal (not a spec 3.1 record type, the same reason scheduledJobs/
// commands/notificationDeliveries above aren't): the approval queue
// (plan's "Ask to Install, Ask to Browse"). One row per request; a
// parent's decision is final and the row keeps its own history rather
// than being deleted, the same "resolved but visible" shape issues use.
export const approvals = sqliteTable("approvals", {
  id: text("id").primaryKey(),
  kind: text("kind").notNull(), // "install_package" | "browse_url" | ...
  personId: text("person_id")
    .notNull()
    .references(() => people.id),
  details: text("details").notNull().default("{}"), // JSON, kind-specific
  status: text("status").notNull().default("pending"), // "pending" | "approved" | "denied"
  decidedByPersonId: text("decided_by_person_id").references(() => people.id),
  decidedAt: text("decided_at"),
  createdAt: text("created_at").notNull(),
});

// Session C (brain and voice), step 1. Tier 1 routing's real embedding
// store, the routing-specific twin of `memoryEmbeddings` above (same
// buffer shape, `space`/`dims`/`vector`/`hlc`). Keyed by
// (package_id, example_hash, space) rather than a single-column primary
// key: a package has several `routing.examples` entries, not one, and
// the composite key is what makes "a changed example re-embeds, an
// unchanged one is a pure lookup" possible - lib/routing.ts hashes each
// example's text and only calls `llm.embed` for hashes not already
// here. No foreign key to a packages table: packages are files on disk
// (lib/plugins.ts's `listPackageIds()`), never a DB row, the same
// reason `manifest.json` itself is never mirrored into SQLite.
export const routingEmbeddings = sqliteTable(
  "routing_embeddings",
  {
    packageId: text("package_id").notNull(),
    exampleHash: text("example_hash").notNull(),
    space: text("space").notNull(),
    example: text("example").notNull(),
    dims: integer("dims").notNull(),
    vector: blob("vector", { mode: "buffer" }).notNull(),
    hlc: text("hlc").notNull(),
    preprocess: text("preprocess").notNull().default("v1"),
  },
  (table) => [primaryKey({ columns: [table.packageId, table.exampleHash, table.space] })],
);

// Session F, step 8. One row per backup target ("2.5: a failure raises
// a Repairs item and two in a row notify admins"): tracked per target
// (id is the literal "local", "smb", or "hub") because a failing NAS
// mount must not mask - or get masked by - the local target still
// working fine, and vice versa. Hub-internal, the same reasoning
// hubIdentity/scheduledJobs above give.
export const backupHealth = sqliteTable("backup_health", {
  id: text("id").primaryKey(),
  consecutiveFailures: integer("consecutive_failures").notNull().default(0),
  lastFailureAt: text("last_failure_at"),
  lastFailureMessage: text("last_failure_message"),
  lastSuccessAt: text("last_success_at"),
});

// Session F, step 8. A configured `smb` target (a NAS share the admin
// has already mounted at the OS level - this hub is not an SMB client,
// it just copies encrypted archives into a directory someone else's
// mount already made available, the same "declared with scan paths"
// shape plan 4.15's NAS mounts use). Only one row per kind exists in
// practice today (id is the literal kind), but a table rather than a
// household setting: `path` is a filesystem detail an admin sets once
// for the whole house, not a per-person preference, and a future
// multi-NAS household needs more than one row without a shape change.
export const backupTargets = sqliteTable("backup_targets", {
  id: text("id").primaryKey(), // "smb" today; "local" and "hub" need no config row
  path: text("path").notNull(),
  enabled: integer("enabled", { mode: "boolean" }).notNull().default(true),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
});

// Session F, step 8: "hub as the interface a robot will use" - a paired
// device pushes ITS OWN already-encrypted backup archive here; this hub
// never has the robot's own backup key, so it is cold storage only,
// never restorable or decryptable from this side. One row per received
// archive (not just files on disk) so GET /api/backups?target=hub can
// list them per device without re-deriving createdAt/bytes from
// filesystem stat calls scattered across every paired device's own
// subdirectory.
export const receivedBackups = sqliteTable("received_backups", {
  id: text("id").primaryKey(),
  deviceId: text("device_id")
    .notNull()
    .references(() => devices.id),
  filename: text("filename").notNull(),
  bytes: integer("bytes").notNull(),
  createdAt: text("created_at").notNull(),
});

// Step 6 (session-d-packages-and-store.md): the store's own active-
// install record. A package with no row here resolves to its bundled
// copy under `backend/packages/<id>/` (lib/packageResolve.ts); a row
// means the store installed a version of it into
// `data/packages/<id>/versions/<version>/` (lib/paths.ts's
// `installedPackageVersionDir`) and that version is what actually runs,
// bundled or not - "weather installed from the local index" (this
// step's own acceptance test) means THIS package's own bundled copy
// gets overridden by a row here. `previousVersion` is rollback's whole
// implementation: the prior version's files are never deleted until a
// NEWER install replaces them, so rollback is just writing this row
// back, no re-download. Hub-internal, like packageStatus above, not a
// spec 3.1 record type.
export const packageInstalls = sqliteTable("package_installs", {
  packageId: text("package_id").primaryKey(),
  version: text("version").notNull(),
  previousVersion: text("previous_version"),
  channel: text("channel").notNull().default("stable"), // "stable" | "beta"
  sourceCommit: text("source_commit").notNull(),
  permissions: text("permissions").notNull(), // JSON string[] - the permission set this version was installed under
  installedAt: text("installed_at").notNull(),
});

// The store's own rollback defense (lib/storeIndex.ts): the highest
// `version` ever seen for each TUF role, so a validly-signed but
// WITHDRAWN older index (the "rolled-back index" tamper case,
// docs/PACKAGES.md) is refused even though its own expiry is still in
// the future - an expiry check alone only catches staleness, never a
// deliberate rollback to an older, still-unexpired file. Persisted (not
// just in-memory) so a reboot can't reset what "the highest version
// seen" means and let a rollback back in.
export const storeIndexState = sqliteTable("store_index_state", {
  role: text("role").primaryKey(), // "root" | "targets" | "timestamp"
  version: integer("version").notNull(),
  updatedAt: text("updated_at").notNull(),
});

// Mirrors spec/schemas/list.schema.json (session-d-packages-and-store.md
// step 8): the frozen D-to-E contract (docs/plans/wave-2.md). `items` is
// JSON text, the same "one hlc for the whole list, not one per item"
// choice the schema's own description explains - a real, deliberate v1
// tradeoff (docs/dev/session-d.md's step 8 entry), not an oversight.
export const lists = sqliteTable("lists", {
  id: text("id").primaryKey(),
  scope: text("scope").notNull().default("household"), // "household" | "person"
  person: text("person").references(() => people.id),
  kind: text("kind").notNull(), // "shopping" | "todo" | "custom"
  title: text("title").notNull(),
  icon: text("icon"),
  items: text("items").notNull().default("[]"), // JSON ListItem[]
  sharedWith: text("shared_with").notNull().default("[]"), // JSON person id[]; only a person's own custom list
  source: text("source").notNull(),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
  deletedAt: text("deleted_at"),
  hlc: text("hlc").notNull(),
});

export const alarms = sqliteTable("alarms", {
  id: text("id").primaryKey(), person: text("person").notNull().references(() => people.id), time: text("time").notNull(),
  days: text("days").notNull(), label: text("label").notNull().default(""), tag: text("tag").notNull().default(""),
  enabled: integer("enabled", { mode: "boolean" }).notNull().default(true), skipUntil: text("skip_until"), sound: text("sound").notNull(),
  snoozeMinutes: integer("snooze_minutes"), source: text("source").notNull(), createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(), deletedAt: text("deleted_at"), hlc: text("hlc").notNull(),
});

// Step 9: "NAS mounts declared with scan paths" (plan 4.15). Declaration
// only, matching backup_targets' own "admin mounts the share at the OS
// level" posture - this is not an SMB client either, just a record of
// where an admin says a media library lives, for whatever media-library
// scanner eventually reads it (none exists yet - no media app/package
// has landed to consume this, so `scanPaths` is stored and returned
// as-is, never walked or indexed by anything in this repo today).
export const nasMounts = sqliteTable("nas_mounts", {
  id: text("id").primaryKey(),
  label: text("label").notNull(),
  path: text("path").notNull(),
  scanPaths: text("scan_paths").notNull().default("[]"), // JSON string[], relative to `path`
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
});

// Step 10: the app half of "the updates projection" (plan 4.15/2.4) -
// the one daily check's own last result, cached so a route doesn't have
// to hit GitHub's API on every page load. Single row (id is always the
// literal "app"). Hub-internal, the same reasoning hubIdentity/
// backupHealth above give - this is a cache of a third party's own
// answer, never a spec-shaped household record.
export const appUpdateState = sqliteTable("app_update_state", {
  id: text("id").primaryKey(),
  checkedAt: text("checked_at").notNull(),
  latestVersion: text("latest_version"),
  latestUrl: text("latest_url"),
  latestSummary: text("latest_summary"),
  error: text("error"),
  // The version `updates.available` was last fired for - a code review
  // (2026-09-06) found the daily updates.check job re-firing the
  // identical notification forever for the same still-unapplied release
  // (nothing here ever changes `installedVersion()`, since self-update
  // isn't built), the same "notify once per genuine transition, not
  // once per check" discipline lib/issues.ts's raiseIssue() already
  // applies to Repairs items.
  notifiedVersion: text("notified_version"),
  // Issue #40: cachedUpdateProjection() (every GET /api/updates/) called
  // projectionFromState(row) with no second argument, always defaulting
  // to assets: [] - checkForAppUpdate()'s own real release assets were
  // only ever returned from the immediate POST /api/updates/check
  // response, never persisted, so every LATER read told the household a
  // new version existed with no download link for it. JSON text (a small,
  // bounded list of {name, url, digest}), the same shape channels/
  // watermarks already use on other tables rather than a side table for
  // what's really one release's worth of denormalized data.
  assetsJson: text("assets_json"),
});

// IMGGEN-HOME-01: one picture job a person started in chat (a new picture, a
// variation or a described edit). Home's own record of the Stack's job: the
// chat card polls this row, never the Stack. The prompt is the person's own
// text, kept on their own record and never written to a log (rule 6a). A
// temporary or Incognito chat never writes a row; its jobs live in memory
// (lib/pictures/jobs.ts). `files` is JSON: the stored pictures, in order.
export const pictureJobs = sqliteTable(
  "picture_jobs",
  {
    id: text("id").primaryKey(),
    personId: text("person_id")
      .notNull()
      .references(() => people.id),
    conversationId: text("conversation_id"),
    turnId: text("turn_id"),
    companionId: text("companion_id"),
    kind: text("kind").notNull(),
    purpose: text("purpose"),
    state: text("state").notNull(),
    stackJob: text("stack_job"),
    percent: integer("percent").notNull().default(0),
    phase: text("phase"),
    position: integer("position"),
    prompt: text("prompt").notNull(),
    request: text("request").notNull(),
    error: text("error"),
    files: text("files").notNull().default("[]"),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
    hlc: text("hlc").notNull(),
  },
  (table) => [index("picture_jobs_person_id_idx").on(table.personId), index("picture_jobs_turn_id_idx").on(table.turnId)],
);

// KIDS-CREATE-01 (lane review 2026-10-17): what a child asked Home to make, one row per ask, the daily limit counted from it. A row stays when the
// job fails or the finished item is held back, so deleting a chat or restarting Home never gives the limit back. Hub-internal, never synced.
export const kidUsage = sqliteTable(
  "kid_usage",
  {
    id: text("id").primaryKey(),
    personId: text("person_id")
      .notNull()
      .references(() => people.id),
    /** The local day (YYYY-MM-DD) the ask was made. */
    day: text("day").notNull(),
    /** picture, video or edit (an edit of their own cartoon counts against the picture limit). */
    kind: text("kind").notNull(),
    units: integer("units").notNull().default(1),
    prompt: text("prompt").notNull().default(""),
    /** asked, made or withheld. */
    outcome: text("outcome").notNull().default("asked"),
    /** The picture job or engine job this ask became, so a withheld result can be marked on the row. */
    ref: text("ref"),
    createdAt: text("created_at").notNull(),
  },
  (table) => [index("kid_usage_person_day_idx").on(table.personId, table.day)],
);

// VIDEO-GEN-05: one video job a person started in chat (a clip from words, or from a picture the Stack made). Home's
// own record of the Stack's job: the chat card polls this row, never the Stack. The prompt is the person's own text,
// kept on their own record and never written to a log (rule 6a). A temporary or Incognito chat never writes a row; its
// jobs live in memory (lib/videos/jobs.ts). `files` is JSON: the stored clip and its poster.
export const videoJobs = sqliteTable(
  "video_jobs",
  {
    id: text("id").primaryKey(),
    personId: text("person_id")
      .notNull()
      .references(() => people.id),
    conversationId: text("conversation_id"),
    turnId: text("turn_id"),
    companionId: text("companion_id"),
    kind: text("kind").notNull(),
    state: text("state").notNull(),
    stackJob: text("stack_job"),
    percent: integer("percent").notNull().default(0),
    phase: text("phase"),
    position: integer("position"),
    prompt: text("prompt").notNull(),
    request: text("request").notNull(),
    error: text("error"),
    files: text("files").notNull().default("[]"),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
    hlc: text("hlc").notNull(),
  },
  (table) => [index("video_jobs_person_id_idx").on(table.personId), index("video_jobs_turn_id_idx").on(table.turnId)],
);

// VIDEO-UI-06: a person's Favorite mark on a Library clip (the Favorite heart on the Create feed and My clips). One row per person and clip, so a
// clip shared with a household member can be a favorite of each without touching the file. `file_id` is the Library file (attachments.id).
export const videoFavorites = sqliteTable(
  "video_favorites",
  {
    id: text("id").primaryKey(),
    personId: text("person_id")
      .notNull()
      .references(() => people.id),
    fileId: text("file_id").notNull(),
    createdAt: text("created_at").notNull(),
    hlc: text("hlc").notNull(),
    provenance: text("provenance").notNull(),
  },
  (table) => [uniqueIndex("video_favorites_person_file_idx").on(table.personId, table.fileId)],
);

// PODCAST-RATE-01: the listening speed a person chose for one show. One row per person and show (`media_sources.id`), private to that person and
// read and written only for them. A speed between 0.5 and 2; the play page's `player.rate` reads it and writes it when the person changes speed.
export const podcastShowRates = sqliteTable(
  "podcast_show_rates",
  {
    id: text("id").primaryKey(),
    personId: text("person_id")
      .notNull()
      .references(() => people.id),
    sourceId: text("source_id").notNull(),
    rate: real("rate").notNull(),
    updatedAt: text("updated_at").notNull(),
    hlc: text("hlc").notNull(),
    provenance: text("provenance").notNull(),
  },
  (table) => [uniqueIndex("podcast_show_rates_person_source_idx").on(table.personId, table.sourceId)],
);

// CREATOR-02 (docs/design/creatoros-port-2026-11-13.md section 7): one row per made item, the spec `creation-record` as JSON in `body`. Written only by
// lib/creations/store.ts `recordCreation`, from a finished job's writer; read only by the person who made it. `file_ids` is the JSON list of the made
// files (looked up with json_each), `made_audience` and `lock` are the copy of the item's mark (lib/adultLock.ts), `parent_id` the record it was made from.
export const creations = sqliteTable(
  "creations",
  {
    id: text("id").primaryKey(),
    personId: text("person_id")
      .notNull()
      .references(() => people.id),
    kind: text("kind").notNull(),
    parentId: text("parent_id"),
    review: text("review").notNull().default("pending"),
    madeAudience: text("made_audience").notNull().default("all-ages"),
    lock: text("lock").notNull().default("off"),
    fileIds: text("file_ids").notNull().default("[]"),
    jobIds: text("job_ids").notNull().default("[]"),
    body: text("body").notNull(),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
    hlc: text("hlc").notNull(),
    provenance: text("provenance").notNull(),
  },
  (table) => [index("creations_person_id_idx").on(table.personId), index("creations_parent_id_idx").on(table.parentId)],
);

// CREATOR-02: the derived index of who is cast in a creation, written in the same transaction as the record and rebuildable from the records. CREATOR-03 reads it.
export const creationCast = sqliteTable(
  "creation_cast",
  {
    creationId: text("creation_id")
      .notNull()
      .references(() => creations.id, { onDelete: "cascade" }),
    subjectId: text("subject_id").notNull(),
    synthId: text("synth_id"),
  },
  (table) => [primaryKey({ columns: [table.creationId, table.subjectId] }), index("creation_cast_synth_id_idx").on(table.synthId)],
);

// ADULT-LOCK-06 (docs/design/video-loras-2026-11-02.md 3.10): the record of every change to an item's Adult lock: who, when, which item, and how. It holds no
// content (no title, prompt, words or file name). It is a record, not a log: no admin page or Status page shows it, and only the creator sees their own
// rows, in the item's menu. `item_id` is the Library file (attachments.id). `action` is `clear` or `mark`; `via` records the creator, admin, automatic or cleanup source.
export const adultMarkLog = sqliteTable(
  "adult_mark_log",
  {
    id: text("id").primaryKey(),
    itemId: text("item_id").notNull(),
    action: text("action", { enum: ["clear", "mark"] }).notNull(),
    actorId: text("actor_id").notNull(),
    via: text("via", { enum: ["creator_passcode", "creator", "admin", "auto", "cleanup"] }).notNull(),
    at: text("at").notNull(),
    hlc: text("hlc").notNull(),
    provenance: text("provenance").notNull(),
  },
  (table) => [index("adult_mark_log_item_idx").on(table.itemId, table.at), index("adult_mark_log_actor_idx").on(table.actorId, table.at)],
);

// STACK-LORAS-01 (docs/plans/stack-owns-loras-2026-11-25.md, Open item 1): the named adults who may use one style (`availability.people`), keyed by the Stack's
// LoRA id. The Stack holds the library and `availability.who`; who is NAMED stays in Home (people are Home's), like `adult_mark_log`. No style data here.
export const loraPeople = sqliteTable("lora_people", {
  loraId: text("lora_id").primaryKey(),
  people: text("people").notNull(), // JSON array of adult person ids
  updatedAt: text("updated_at").notNull(),
  hlc: text("hlc").notNull(),
  provenance: text("provenance").notNull(),
});

// MEDIA-LIB-01 / MEDIA-PROGRESS-01 (docs/design/media-apps-blend-2026-10-17.md, section 7): the four media records of
// spec-v0.1.163 (MediaSource, MediaItem, MediaProgress, MediaCollection) in one migration so no later media slice needs
// one. Each spec object field is stored as JSON text; the fields the app filters or joins on are real columns.
// `deleted_at` and `trash_until` are the record envelope's soft delete (TRASH-01), one definition for every record.
export const mediaSources = sqliteTable(
  "media_sources",
  {
    id: text("id").primaryKey(), // msrc-...
    kind: text("kind").notNull(), // root | feed | channel | link
    scope: text("scope").notNull(), // household | person
    ownerPersonId: text("owner_person_id").references(() => people.id),
    label: text("label").notNull(),
    rootMountId: text("root_mount_id"), // a nas_mounts row, null for a folder on the hub's own disk
    rootPath: text("root_path"), // absolute folder, kind root only
    rootKinds: text("root_kinds"), // JSON array of the media kinds the root holds
    feedId: text("feed_id"),
    url: text("url"),
    station: text("station"), // JSON (spec MediaSource.station), kind station only (RADIO-02)
    productionId: text("production_id"), // the show's media_productions row, kind production only (TALENT-02)
    extractor: text("extractor"),
    auto: text("auto").notNull().default("{}"), // JSON (spec MediaSource.auto)
    speed: real("speed"),
    skipIntroS: integer("skip_intro_s").notNull().default(0),
    skipOutroS: integer("skip_outro_s").notNull().default(0),
    pollMinutes: integer("poll_minutes").notNull().default(60),
    paused: integer("paused", { mode: "boolean" }).notNull().default(false),
    lastCheckedAt: text("last_checked_at"),
    lastStatus: text("last_status"), // ok | failed | quiet | root_missing
    failures: integer("failures").notNull().default(0),
    backoffUntil: text("backoff_until"),
    visibleTo: text("visible_to").notNull().default('"household"'), // JSON: "household" or a list of person ids
    archive: text("archive").notNull().default("[]"), // JSON string[]: deleted stays gone
    // Hub-internal scan state (not on the spec record): prune is deferred while a root looks unavailable, and the last
    // scan's counters feed the admin's "last scanned" line.
    lastScanSummary: text("last_scan_summary"),
    prune: integer("prune", { mode: "boolean" }).notNull().default(true),
    deletedAt: text("deleted_at"),
    trashUntil: text("trash_until"),
    createdAt: text("created_at").notNull(),
    hlc: text("hlc").notNull(),
    provenance: text("provenance").notNull(),
  },
  (table) => [index("media_sources_kind_idx").on(table.kind), index("media_sources_root_path_idx").on(table.rootPath)],
);

// MUSIC-WIKI-01: a local copy of what Wikipedia and Commons say about a matched artist (short bio, one photo with its licence line).
// A reconstructible cache keyed by the MusicBrainz artist id, not a household record: the photo file lives in the cache data class.
// status: found (bio and/or photo kept), none (no usable page), withheld (a person under 18 or of unknown age: nothing kept).
export const musicArtistProfiles = sqliteTable("music_artist_profiles", {
  musicbrainzArtistId: text("musicbrainz_artist_id").primaryKey(),
  status: text("status").notNull(),
  wikidataId: text("wikidata_id"),
  bio: text("bio"),
  bioUrl: text("bio_url"),
  photoFile: text("photo_file"),
  photoMime: text("photo_mime"),
  photoCredit: text("photo_credit"),
  checkedAt: text("checked_at").notNull(),
  hlc: text("hlc").notNull(),
  provenance: text("provenance").notNull(),
});

// MUSIC-FACTS-01: local two-sentence fact for a matched MusicBrainz recording.
export const musicSongFacts = sqliteTable("music_song_facts", {
  musicbrainzRecordingId: text("musicbrainz_recording_id").primaryKey(),
  status: text("status").notNull(),
  summary: text("summary"),
  pageUrl: text("page_url"),
  fetchedAt: text("fetched_at").notNull(),
  hlc: text("hlc").notNull(),
});

export const musicDjLines = sqliteTable("music_dj_lines", {
  id: text("id").primaryKey(),
  personId: text("person_id").notNull().references(() => people.id, { onDelete: "cascade" }),
  mediaId: text("media_id").notNull(),
  position: text("position").notNull(),
  audioPath: text("audio_path").notNull(),
  wordsCount: integer("words_count").notNull(),
  createdAt: text("created_at").notNull(),
  expiresAt: text("expires_at").notNull(),
  hlc: text("hlc").notNull(),
}, (table) => [index("music_dj_lines_person_idx").on(table.personId, table.createdAt), index("music_dj_lines_media_idx").on(table.personId, table.mediaId, table.position)]);

// MUSIC-STUDIO-S2, MUSIC-LISTEN-C5: a saved song style and a band the household made. Both tables share one column set and one
// store (lib/music/madeRecords.ts). `name` is the style's title or the band's name, kept as a column for listing and ordering;
// `body` is the rest of the spec record (style, seed, shared_to and the band's own fields) as JSON. A person's own words live
// here, so nothing logs a row (rule 6a). person_id is null for a starter style that ships with Music.
function madeRecordTable(name: string) {
  return sqliteTable(
    name,
    {
      id: text("id").primaryKey(),
      personId: text("person_id").references(() => people.id),
      name: text("name").notNull(),
      origin: text("origin").notNull(), // song_styles: starter|household. made_artists: made
      body: text("body").notNull(),
      source: text("source").notNull().default("hub"), // hub|local
      provenance: text("provenance").notNull(),
      hlc: text("hlc").notNull(),
      createdAt: text("created_at").notNull(),
      updatedAt: text("updated_at").notNull(),
      deletedAt: text("deleted_at"),
    },
    (t) => [index(`${name}_person_idx`).on(t.personId)],
  );
}
export const songStyles = madeRecordTable("song_styles");
export const madeArtists = madeRecordTable("made_artists");
// MUSIC-STUDIO-ALBUM: an album the household made. Same column set and store as the two above (kind made_album).
export const madeAlbums = madeRecordTable("made_albums");

// MUSIC-STUDIO-EDIT: the version a made record had before an edit or a remake replaced it. An edit is a revision with provenance,
// never a silent overwrite, so the earlier version stays retrievable. `body` is the whole prior record as JSON (a person's own words:
// nothing logs a row, rule 6a). Rows go with the person (personLifecycle) and are never shown to anyone but the owner or a parent.
export const madeRevisions = sqliteTable(
  "made_revisions",
  {
    id: text("id").primaryKey(),
    kind: text("kind").notNull(), // song_style | made_artist | made_album
    recordId: text("record_id").notNull(),
    personId: text("person_id").references(() => people.id),
    body: text("body").notNull(),
    reason: text("reason").notNull(), // edit | remake
    provenance: text("provenance").notNull(),
    hlc: text("hlc").notNull(),
    createdAt: text("created_at").notNull(),
  },
  (t) => [index("made_revisions_record_idx").on(t.kind, t.recordId, t.createdAt)],
);

// MUSIC-DATA-01: a local copy of an album's front cover from the Cover Art Archive, keyed by the MusicBrainz release group id.
// A reconstructible cache, not a household record: the image file lives in the cache data class. status: found | none (no cover).
export const musicAlbumCovers = sqliteTable("music_album_covers", {
  musicbrainzReleaseGroupId: text("musicbrainz_release_group_id").primaryKey(),
  status: text("status").notNull(),
  file: text("file"),
  mime: text("mime"),
  checkedAt: text("checked_at").notNull(),
  hlc: text("hlc").notNull(),
  provenance: text("provenance").notNull(),
});

export const mediaItems = sqliteTable(
  "media_items",
  {
    id: text("id").primaryKey(), // media-...
    kind: text("kind").notNull(),
    title: text("title").notNull(),
    subtitle: text("subtitle"),
    description: text("description"),
    sourceId: text("source_id").notNull().references(() => mediaSources.id),
    parentId: text("parent_id"), // a folder audiobook's chapter files point at the book
    // location is exactly one shape: a saved copy, a root file, or a stream-only address.
    locFileId: text("loc_file_id"),
    locRootId: text("loc_root_id"),
    locPath: text("loc_path"),
    locUrl: text("loc_url"),
    mediaType: text("media_type").notNull(),
    durationS: real("duration_s"),
    size: integer("size"),
    width: integer("width"),
    height: integer("height"),
    videoCodec: text("video_codec"),
    audioCodec: text("audio_codec"),
    playable: text("playable").notNull(), // original | transcode | none | unknown
    artwork: text("artwork"), // JSON {file_id} | {path} | null
    previews: text("previews"), // JSON
    chapters: text("chapters").notNull().default("[]"),
    subtitles: text("subtitles").notNull().default("[]"),
    series: text("series"),
    season: integer("season"),
    episode: integer("episode"),
    artist: text("artist"),
    album: text("album"),
    albumArtist: text("album_artist"),
    // MUSIC-LIKE-01: the made band this song belongs to (spec media-item `made_artist_id`); null for a song found on disk.
    madeArtistId: text("made_artist_id"),
    // MUSIC-MB-01: optional MusicBrainz ids (spec media-item), from an embedded tag or the background match. The checked key
    // is hub-internal: the normalised text last searched, so an unmatched song is not searched again until its text changes.
    musicbrainzRecordingId: text("musicbrainz_recording_id"),
    musicbrainzArtistId: text("musicbrainz_artist_id"),
    musicbrainzReleaseGroupId: text("musicbrainz_release_group_id"),
    musicbrainzCheckedKey: text("musicbrainz_checked_key"),
    trackNo: integer("track_no"),
    discNo: integer("disc_no"),
    year: integer("year"),
    genre: text("genre"),
    author: text("author"),
    narrator: text("narrator"),
    seriesIndex: real("series_index"),
    locatorKind: text("locator_kind").notNull().default("none"),
    external: text("external"), // JSON (spec MediaItem.external)
    lyrics: text("lyrics_json"), // JSON (spec MediaItem.lyrics)
    lockedFields: text("locked_fields_json"), // JSON (spec MediaItem.locked_fields); null means none
    externalId: text("external_id"), // external.id lifted for the (source_id, external id) identity
    advisoryExplicit: integer("advisory_explicit", { mode: "boolean" }).notNull().default(false),
    advisorySource: text("advisory_source").notNull().default("tag"),
    bandOk: text("band_ok").notNull(), // child | teen | adult
    verifiedByPersonId: text("verified_by_person_id"),
    addedAt: text("added_at").notNull(),
    fingerprint: text("fingerprint"), // size-mtime for a root file, sha256 for a saved copy
    hidden: integer("hidden", { mode: "boolean" }).notNull().default(false),
    // Hub-internal scan bookkeeping: the scan that last saw the file, and since when a pruned item has been missing.
    lastSeenScan: text("last_seen_scan"),
    missingSince: text("missing_since"),
    pages: integer("pages"), // a PDF's page count (the spec item has no field for it)
    probeFailedFp: text("probe_failed_fp"), // the fingerprint a probe gave up on; retried only when the file changes
    deletedAt: text("deleted_at"),
    trashUntil: text("trash_until"),
    createdAt: text("created_at").notNull(),
    hlc: text("hlc").notNull(),
    provenance: text("provenance").notNull(),
    // MEDIA-SCALE-01: when the item came out (a podcast's publish date, else when it was added), computed by the database from `external`, so
    // "newest" and "oldest" are an index walk for every kind of media, never a sort in code. Never written.
    publishedAt: text("published_at").generatedAlwaysAs(sql`COALESCE(json_extract(external, '$.published_at'), added_at)`, { mode: "virtual" }),
  },
  (table) => [
    // Identity: one item per (source_id, external id) or per (root_id, path); a re-scan updates, never duplicates.
    uniqueIndex("media_items_external_idx").on(table.sourceId, table.externalId).where(sql`${table.externalId} IS NOT NULL`),
    uniqueIndex("media_items_root_path_idx").on(table.locRootId, table.locPath).where(sql`${table.locRootId} IS NOT NULL`),
    index("media_items_source_kind_idx").on(table.sourceId, table.kind),
    index("media_items_kind_band_idx").on(table.kind, table.bandOk),
    index("media_items_parent_idx").on(table.parentId),
    index("media_items_made_artist_idx").on(table.madeArtistId),
    index("media_items_file_idx").on(table.locFileId),
    index("media_items_dupes_idx").on(table.size, table.title),
    // MEDIA-SCALE-01: keyset paging by date within a show, an album, a library: (container, date, id) is the order every list pages by.
    index("media_items_source_pub_idx").on(table.sourceId, table.publishedAt, table.id),
    index("media_items_kind_pub_idx").on(table.kind, table.publishedAt, table.id),
  ],
);

export const podcastSegmentLinks = sqliteTable("podcast_segment_links", {
  mediaItemId: text("media_item_id").primaryKey().references(() => mediaItems.id, { onDelete: "cascade" }),
  sha256: text("sha256").notNull(), pipelineVersion: text("pipeline_version").notNull().default("1"), state: text("state").notNull(), recordId: text("record_id"), jobId: text("job_id"),
  record: text("record"), reason: text("reason"), updatedAt: text("updated_at").notNull(),
});

// A Stack-owned show key is random and contains no Home/source identity. Segment records are
// content-addressed separately so identical saved copies can share analysis by SHA and pipeline.
export const podcastShowKeys = sqliteTable("podcast_show_keys", {
  sourceId: text("source_id").primaryKey().references(() => mediaSources.id, { onDelete: "cascade" }),
  showKey: text("show_key").notNull().unique(),
});
// RADIO-05: a recording in progress, kept so a hub restart can re-arm its stop time or finish it. The row goes when the file is imported or the job ends.
export const radioRecordings = sqliteTable("radio_recordings", {
  jobId: text("job_id").primaryKey(),
  personId: text("person_id").notNull().references(() => people.id, { onDelete: "cascade" }),
  stationId: text("station_id").notNull(),
  stationName: text("station_name").notNull(),
  stationUrl: text("station_url").notNull(),
  outputDir: text("output_dir").notNull(),
  startedAt: text("started_at").notNull(),
  stopAt: text("stop_at").notNull(),
  state: text("state").notNull().default("active"),
});
export const podcastSegmentRecords = sqliteTable("podcast_segment_records", {
  sha256: text("sha256").notNull(), pipelineVersion: text("pipeline_version").notNull(),
  state: text("state").notNull(), recordId: text("record_id"), jobId: text("job_id"), record: text("record"), reason: text("reason"), updatedAt: text("updated_at").notNull(),
}, (table) => [primaryKey({ columns: [table.sha256, table.pipelineVersion] })]);

// AD-SKIP-WATCH-01: which shows Home has asked the Stack to watch. One row per feed address; `want` is what Home wants ("on" registers a watch,
// "off" means delete it), `stack_watch_id` is what the Stack answered, and a row stays until the Stack has confirmed the wish, so a Stack that
// was down at unfollow time is told later. No person, no setting per person: the Stack sees only the feed address.
export const podcastWatches = sqliteTable("podcast_watches", {
  feedUrl: text("feed_url").primaryKey(), sourceId: text("source_id"), want: text("want").notNull(), stackWatchId: text("stack_watch_id"),
  intervalMin: integer("interval_min").notNull().default(60), registeredInterval: integer("registered_interval"), backfill: integer("backfill").notNull().default(3),
  attempts: integer("attempts").notNull().default(0), lastError: text("last_error"), lastSyncAt: text("last_sync_at"), updatedAt: text("updated_at").notNull(),
});
// What the Stack last said about each watched episode (the progress the rows, the episode page, Downloads and the mini player show). `adopted`
// is set once the Stack's copy is in the household file store and its segment record is stored, so the skip plan by file hash applies.
export const podcastWatchEpisodes = sqliteTable("podcast_watch_episodes", {
  sourceId: text("source_id").notNull(), guid: text("guid").notNull(), mediaItemId: text("media_item_id"), enclosureUrl: text("enclosure_url"),
  state: text("state").notNull(), percent: integer("percent"), fileSha256: text("file_sha256"), reason: text("reason"), fixAction: text("fix_action"),
  adopted: integer("adopted", { mode: "boolean" }).notNull().default(false), updatedAt: text("updated_at").notNull(),
  // AD-STATS-01: an adult asked for this one episode to be analysed ("Analyse and skip ads") although its show's ad skipping is Off. Set only by that
  // button; cleared when the copy is adopted, and ignored after a day. While it is set, Home asks the Stack to watch this show for this episode alone.
  requested: integer("requested", { mode: "boolean" }).notNull().default(false),
}, (table) => [primaryKey({ columns: [table.sourceId, table.guid] })]);

// AD-STATS-01: the ad breaks a person's player really skipped, one row per person, episode and break start (a replay counts once; Undo removes the row).
// `seconds` is the length the saved plan gives that break, never a number the browser claims. Time saved is counted from here; the ads the Stack
// found but nobody skipped are counted from the segment records instead, and the screens say which is which.
export const podcastAdSkips = sqliteTable("podcast_ad_skips", {
  personId: text("person_id").notNull().references(() => people.id, { onDelete: "cascade" }),
  mediaItemId: text("media_item_id").notNull().references(() => mediaItems.id, { onDelete: "cascade" }),
  startSec: integer("start_sec").notNull(), kind: text("kind").notNull(), seconds: integer("seconds").notNull(), skippedAt: text("skipped_at").notNull(),
}, (table) => [primaryKey({ columns: [table.personId, table.mediaItemId, table.startSec] }), index("podcast_ad_skips_at_idx").on(table.skippedAt)]);

// MUSIC-ID-01 (docs/design/music-identify-2026-11-13.md): each scanned library song's Chromaprint fingerprint, kept next to the library
// records so a heard clip is matched against the household's own music with no network. `fingerprint` is base64 of little-endian 32-bit
// words ('' when fpcalc could not read the file, so it is not retried until the file changes); `file_key` is the item's own
// `media_items.fingerprint` (size-mtime) when this was made. Nothing here is a person, a device or something heard.
export const musicFingerprints = sqliteTable("music_fingerprints", {
  itemId: text("item_id").primaryKey().references(() => mediaItems.id, { onDelete: "cascade" }),
  fingerprint: text("fingerprint").notNull(),
  fileKey: text("file_key").notNull(),
  createdAt: text("created_at").notNull(),
});

// LYRICS-LOOKUP: the receipts and pause state for the lyrics lookup
// (lib/media/lyricsLookup.ts). One row per media item the lookup already
// ran for (a hit or a miss), so the same item is never asked about twice;
// the title and artist it was asked by are deliberately not stored. The
// second table is the single-row backoff state: while the service refuses,
// lookups pause for 3600 s, doubling on each refusal up to 86400 s, and an
// answer from the service (a hit or a miss) resets it. Hub-internal, not a
// spec record, the same call mediaWatchDays above made for the identical
// "private metering" reason.
export const lyricsLookups = sqliteTable("lyrics_lookups", {
  itemId: text("item_id").primaryKey(),
  lookedUpAt: integer("looked_up_at").notNull(), // epoch ms
  outcome: text("outcome").notNull(), // "hit" | "miss"
});

export const lyricsLookupState = sqliteTable("lyrics_lookup_state", {
  id: integer("id").primaryKey(), // always 1
  pausedUntil: integer("paused_until").notNull().default(0), // epoch ms, 0 = not paused
  backoffS: integer("backoff_s").notNull().default(0), // current backoff in seconds, 0 = no refusal run
});

// Podcast transcript payload and fetch bookkeeping are hub-internal; MediaItem.external
// remains exactly the spec's extractor identity object.
export const podcastTranscripts = sqliteTable("podcast_transcripts", {
  itemId: text("item_id").primaryKey(),
  transcriptUrl: text("transcript_url"),
  source: text("source"), // publisher | stack
  text: text("text"),
  segments: text("segments").notNull().default("[]"), // JSON array of {start_s, text}
  summary: text("summary"),
  takeaways: text("takeaways"), // JSON array of strings
  jobId: text("job_id"),
  updatedAt: text("updated_at").notNull(),
  hlc: text("hlc").notNull(),
});

export const transcripts = sqliteTable("transcripts", {
  id: text("id").primaryKey(), // A Library item is a media item or an uploaded file, so this id has no single parent table to reference.
  libraryItemId: text("library_item_id").notNull(),
  ownerId: text("owner_id").notNull().references(() => people.id), language: text("language").notNull(), currentRevision: integer("current_revision").notNull(),
  segments: text("segments").notNull(), speakers: text("speakers").notNull(), vocabulary: text("vocabulary").notNull(), provenance: text("provenance").notNull(), hlc: text("hlc").notNull(),
}, table => [index("transcripts_item_idx").on(table.libraryItemId)]);
export const transcriptRevisions = sqliteTable("transcript_revisions", {
  id: text("id").primaryKey(), transcriptId: text("transcript_id").notNull().references(() => transcripts.id, { onDelete: "cascade" }), n: integer("n").notNull(),
  author: text("author").notNull(), reason: text("reason").notNull(), ops: text("ops").notNull(), provenance: text("provenance").notNull(), hlc: text("hlc").notNull(),
}, table => [uniqueIndex("transcript_revisions_transcript_n_idx").on(table.transcriptId, table.n), index("transcript_revisions_transcript_idx").on(table.transcriptId, table.n)]);
export const captionTracks = sqliteTable("caption_tracks", {
  id: text("id").primaryKey(), transcriptId: text("transcript_id").notNull().references(() => transcripts.id, { onDelete: "cascade" }), language: text("language").notNull(), basedOnRevision: integer("based_on_revision").notNull(),
  cues: text("cues").notNull(), style: text("style").notNull(), provenance: text("provenance").notNull(), hlc: text("hlc").notNull(),
}, table => [index("caption_tracks_transcript_idx").on(table.transcriptId)]);

export const mediaProgress = sqliteTable(
  "media_progress",
  {
    id: text("id").primaryKey(), // mprg-...
    personId: text("person_id").notNull().references(() => people.id),
    mediaId: text("media_id").notNull().references(() => mediaItems.id),
    position: text("position").notNull(), // JSON {seconds} | {locator, percent}
    durationS: real("duration_s"),
    completed: integer("completed", { mode: "boolean" }).notNull().default(false),
    plays: integer("plays").notNull().default(0),
    skips: integer("skips").notNull().default(0),
    finishes: integer("finishes").notNull().default(0),
    marks: text("marks").notNull().default("[]"),
    deviceId: text("device_id"),
    updatedAt: text("updated_at").notNull(), // the server clock after skew correction
    hlc: text("hlc").notNull(),
    provenance: text("provenance").notNull(),
  },
  (table) => [uniqueIndex("media_progress_person_media_idx").on(table.personId, table.mediaId), index("media_progress_person_updated_idx").on(table.personId, table.updatedAt)],
);

export const mediaCollections = sqliteTable(
  "media_collections",
  {
    id: text("id").primaryKey(), // mcol-...
    personId: text("person_id").notNull().references(() => people.id),
    kind: text("kind").notNull(), // liked | watch_later | queue | playlist | watchlist | pins
    title: text("title").notNull(),
    description: text("description").notNull().default(""),
    items: text("items").notNull().default("[]"), // JSON [{media_id, added_at, position, status}]
    pointer: integer("pointer"),
    sharedTo: text("shared_to"), // JSON: null (private), "household" or a list of person ids
    rules: text("rules"), // reserved for smart playlists, null today
    mediaKind: text("media_kind").notNull().default("music"), // MEDIA-PARITY-02: what a playlist holds, music | video
    members: text("members").notNull().default("[]"), // JSON person ids, besides the owner, who may add items to a shared playlist
    coverFileId: text("cover_file_id"), // a household file used as the playlist cover; null draws from the first items
    deletedAt: text("deleted_at"),
    trashUntil: text("trash_until"),
    createdAt: text("created_at").notNull(),
    hlc: text("hlc").notNull(),
    provenance: text("provenance").notNull(),
  },
  (table) => [
    index("media_collections_person_kind_idx").on(table.personId, table.kind),
    // One liked, one watch later and one queue per person exist by construction.
    uniqueIndex("media_collections_singleton_idx").on(table.personId, table.kind).where(sql`${table.kind} IN ('liked', 'watch_later', 'queue')`),
  ],
);

// YT-SYNC-01: provider-owned list membership and outbound account actions are
// isolated by person. A snapshot row is retained as a tombstone after a
// complete provider listing stops containing it.
export const videoAccountSync = sqliteTable("video_account_sync", {
  personId: text("person_id").notNull().references(() => people.id),
  list: text("list").notNull(),
  remoteId: text("remote_id").notNull(),
  title: text("title").notNull(),
  channelId: text("channel_id"),
  channelTitle: text("channel_title"),
  durationSeconds: real("duration_seconds"),
  playlistId: text("playlist_id"),
  mediaItemId: text("media_item_id"),
  setVideoId: text("set_video_id"),
  collectionId: text("collection_id"),
  added: integer("added", { mode: "boolean" }).notNull().default(false),
  active: integer("active", { mode: "boolean" }).notNull().default(true),
  updatedAt: text("updated_at").notNull(),
  hlc: text("hlc").notNull(),
}, (t) => [primaryKey({ columns: [t.personId, t.list, t.remoteId] }), index("video_account_sync_person_list_idx").on(t.personId, t.list)]);

export const videoAccountSyncState = sqliteTable("video_account_sync_state", {
  personId: text("person_id").notNull().references(() => people.id),
  list: text("list").notNull(),
  complete: integer("complete", { mode: "boolean" }).notNull().default(false),
  checkedAt: text("checked_at"),
  error: text("error"),
}, (t) => [primaryKey({ columns: [t.personId, t.list] })]);

export const videoAccountOutbox = sqliteTable("video_account_outbox", {
  id: text("id").primaryKey(),
  personId: text("person_id").notNull().references(() => people.id),
  action: text("action").notNull(),
  remoteId: text("remote_id").notNull(),
  status: text("status").notNull().default("pending"),
  error: text("error"),
  createdAt: text("created_at").notNull(),
  finishedAt: text("finished_at"),
}, (t) => [index("video_account_outbox_person_status_idx").on(t.personId, t.status)]);

// NEWS-02 (docs/design/news-app-2026-10-17.md section 7): the three person-scope News records. Each row belongs to one
// person, is shown to that person only (never to another person or an admin page, RULES 6a), carries the spec's id,
// provenance and clock stamp, and goes with the person when they are forgotten (lib/personLifecycle.ts).
// A person's follow of a topic or a source (spec NewsInterest). One row per person and channel.
// IMG-SUBJECT-01: a person's saved picture subject; private unless explicitly shared.
export const mediaSubjects = sqliteTable(
  "media_subjects",
  {
    id: text("id").primaryKey(),
    ownerPersonId: text("owner_person_id").notNull().references(() => people.id),
    name: text("name").notNull(),
    kind: text("kind").notNull(),
    sharedWith: text("shared_with").notNull().default("[]"),
    look: text("look").notNull(),
    referenceIds: text("reference_ids").notNull().default("[]"),
    real: integer("real", { mode: "boolean" }).notNull().default(false),
    // CREATOR-04: the cast record's links. `synthId` mirrors synth.subject_id (written in the same transaction); `personId` is the
    // household member a subject was made from (real and the minor fact are derived from it at read time, never stored here).
    synthId: text("synth_id"),
    personId: text("person_id"),
    voice: text("voice"),
    trainedStyleId: text("trained_style_id"),
    lockedDescription: text("locked_description"),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
    hlc: text("hlc").notNull(),
    provenance: text("provenance").notNull(),
  },
  (table) => [
    index("media_subjects_owner_idx").on(table.ownerPersonId),
    uniqueIndex("media_subjects_person_idx").on(table.personId).where(sql`${table.personId} IS NOT NULL`),
    uniqueIndex("media_subjects_synth_idx").on(table.synthId).where(sql`${table.synthId} IS NOT NULL`),
  ],
);

// PRODUCTION-01: the spec's private, shareable production record. Structured media stays in JSON
// so script/cast edits remain additive operations over one portable record.
export const mediaProductions = sqliteTable(
  "media_productions",
  {
    id: text("id").primaryKey(),
    ownerPersonId: text("owner_person_id").notNull().references(() => people.id),
    title: text("title").notNull(),
    summary: text("summary").notNull().default(""),
    sharedTo: text("shared_to").notNull().default("[]"),
    cast: text("cast").notNull().default("[]"),
    sets: text("sets").notNull().default("[]"),
    props: text("props").notNull().default("[]"),
    episodes: text("episodes").notNull().default("[]"),
    clipFileIds: text("clip_file_ids").notNull().default("[]"),
    pictureFileIds: text("picture_file_ids").notNull().default("[]"),
    musicLineIds: text("music_line_ids").notNull().default("[]"),
    voiceLineIds: text("voice_line_ids").notNull().default("[]"),
    finishedCutFileIds: text("finished_cut_file_ids").notNull().default("[]"),
    show: text("show").notNull().default("null"), // JSON (spec MediaProduction.show), null for a production that is not a spoken show (TALENT-02)
    studioProject: text("studio_project"), // JSON generic Studio project shell and ordered timeline pieces, null for other productions
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
    hlc: text("hlc").notNull(),
    provenance: text("provenance").notNull(),
  },
  (table) => [index("media_productions_owner_idx").on(table.ownerPersonId)],
);

export const filmRuns = sqliteTable("film_runs", {
  id: text("id").primaryKey(), personId: text("person_id").notNull().references(() => people.id),
  productionId: text("production_id"), idea: text("idea").notNull(), planJson: text("plan_json"),
  state: text("state").notNull(), stage: text("stage"), doneSteps: integer("done_steps").notNull().default(0),
  totalSteps: integer("total_steps").notNull().default(0), filmFileId: text("film_file_id"), note: text("note"),
  errorLine: text("error_line"), goAhead: integer("go_ahead", { mode: "boolean" }).notNull(),
  /** LONGFORM-01: a scene run belongs to a long-form production's parent run, and a scene may be several runs that share a scene key. */
  parentId: text("parent_id"), sceneKey: text("scene_key"),
  /** VF-FILMPROGRESS-01: what exists nowhere else about a film's shots (the shot-to-job link, a held reason, the failure words, later the repair note), as JSON; null for a run made before it. Per-shot state and percent are read from the clips' own video jobs, never stored here. */
  progressJson: text("progress_json"),
  createdAt: text("created_at").notNull(), updatedAt: text("updated_at").notNull(),
}, (table) => [index("film_runs_person_idx").on(table.personId), index("film_runs_state_idx").on(table.state), index("film_runs_parent_idx").on(table.parentId)]);

/**
 * LONGFORM-01: the documents of a long-form production (treatment, bible, outline, scripts, shot lists), one versioned row per kind and key.
 * Owned by the production's owner; nothing here is shared on its own. `provenance` says how the row came to be (the model, the person, a rewrite).
 */
export const productionDocuments = sqliteTable("production_documents", {
  id: text("id").primaryKey(),
  productionId: text("production_id").notNull(),
  ownerPersonId: text("owner_person_id").notNull().references(() => people.id),
  kind: text("kind").notNull(),
  key: text("key").notNull(),
  json: text("json").notNull(),
  version: integer("version").notNull().default(1),
  approved: integer("approved", { mode: "boolean" }).notNull().default(false),
  provenance: text("provenance").notNull(),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
  hlc: text("hlc").notNull(),
}, (table) => [uniqueIndex("production_documents_slot").on(table.productionId, table.kind, table.key), index("production_documents_owner_idx").on(table.ownerPersonId)]);

export const newsInterests = sqliteTable(
  "news_interests",
  {
    id: text("id").primaryKey(),
    personId: text("person_id").notNull().references(() => people.id),
    kind: text("kind").notNull(), // topic|source
    key: text("key").notNull(), // a topic id or a feed- id
    followed: integer("followed", { mode: "boolean" }).notNull().default(false),
    affinity: real("affinity").notNull().default(0),
    inferred: integer("inferred", { mode: "boolean" }).notNull().default(false),
    updatedAt: text("updated_at").notNull(),
    hlc: text("hlc").notNull(),
    provenance: text("provenance").notNull(),
  },
  (table) => [uniqueIndex("news_interests_person_channel_idx").on(table.personId, table.kind, table.key)],
);

// A story a person saved (spec NewsSave). The title and publisher are kept so the Saved list still draws if the item left the shelf.
export const newsSaves = sqliteTable(
  "news_saves",
  {
    id: text("id").primaryKey(),
    personId: text("person_id").notNull().references(() => people.id),
    itemId: text("item_id").notNull(),
    storyId: text("story_id").notNull(),
    canonicalUrl: text("canonical_url").notNull(),
    title: text("title").notNull(),
    publisher: text("publisher").notNull(),
    savedAt: text("saved_at").notNull(),
    offline: integer("offline", { mode: "boolean" }).notNull().default(false),
    hlc: text("hlc").notNull(),
    provenance: text("provenance").notNull(),
  },
  (table) => [uniqueIndex("news_saves_person_item_idx").on(table.personId, table.itemId)],
);

// READER-05: an article saved by one person. The row persists if its book is later uninstalled or leaves that person's band list.
export const referenceSaves = sqliteTable(
  "reference_saves",
  {
    id: text("id").primaryKey(),
    personId: text("person_id").notNull().references(() => people.id),
    book: text("book").notNull(),
    path: text("path").notNull(),
    title: text("title").notNull(),
    savedAt: text("saved_at").notNull(),
    offline: integer("offline", { mode: "boolean" }).notNull().default(false),
    hlc: text("hlc").notNull(),
    provenance: text("provenance").notNull(),
  },
  (table) => [uniqueIndex("reference_saves_person_book_path_idx").on(table.personId, table.book, table.path)],
);

// One person's open of a story (spec NewsRead): pruned at 90 days, feeds only the affinity and the person's own dimmed cards.
export const newsReads = sqliteTable(
  "news_reads",
  {
    id: text("id").primaryKey(),
    personId: text("person_id").notNull().references(() => people.id),
    itemId: text("item_id").notNull(),
    storyId: text("story_id").notNull(),
    openedAt: text("opened_at").notNull(),
    readS: integer("read_s").notNull().default(0),
    finished: integer("finished", { mode: "boolean" }).notNull().default(false),
    feedback: text("feedback"), // more|less|null
    hlc: text("hlc").notNull(),
    provenance: text("provenance").notNull(),
  },
  (table) => [index("news_reads_person_item_idx").on(table.personId, table.itemId)],
);

// NEWS-LOOK-02 (spec NewsSearchRecent): one search a person ran in News, kept so the Search page can offer it again. Person scope,
// never created for a child or a guest, at most 20 per person (oldest pruned), one per person and lower-cased query.
export const newsSearchRecents = sqliteTable(
  "news_search_recents",
  {
    id: text("id").primaryKey(),
    personId: text("person_id").notNull().references(() => people.id),
    q: text("q").notNull(),
    at: text("at").notNull(),
    hlc: text("hlc").notNull(),
    provenance: text("provenance").notNull(),
  },
  (table) => [uniqueIndex("news_search_recents_person_q_idx").on(table.personId, sql`lower(${table.q})`)],
);

// MEDIA-KID-01: internal, private metering. Not synced as media records or exposed to admins.
export const mediaWatchDays = sqliteTable("media_watch_days", {
  personId: text("person_id").notNull().references(() => people.id),
  day: text("day").notNull(),
  usedS: real("used_s").notNull().default(0),
  audioS: real("audio_s").notNull().default(0),
  extendedMin: integer("extended_min").notNull().default(0),
  notified: integer("notified", { mode: "boolean" }).notNull().default(false),
}, (table) => [primaryKey({ columns: [table.personId, table.day] })]);

export const mediaWatchSessions = sqliteTable("media_watch_sessions", {
  personId: text("person_id").notNull().references(() => people.id),
  sessionKey: text("session_key").notNull(),
  mediaId: text("media_id").notNull(),
  deviceId: text("device_id"),
  positionS: real("position_s"),
  sampledAt: text("sampled_at").notNull(),
  playing: integer("playing", { mode: "boolean" }).notNull().default(true),
}, (table) => [primaryKey({ columns: [table.personId, table.sessionKey] })]);
// MUSIC-GEN-03: private requests, progress and version lineage. Files are separate attachments.
export const musicJobs = sqliteTable("music_jobs", {
  id: text("id").primaryKey(), personId: text("person_id").notNull().references(() => people.id),
  conversationId: text("conversation_id"), turnId: text("turn_id"), companionId: text("companion_id"), task: text("task").notNull(), request: text("request").notNull(),
  stackJob: text("stack_job"), state: text("state").notNull(), stage: text("stage"), progress: real("progress").notNull().default(0),
  etaSeconds: real("eta_seconds"), position: integer("position"), errorCode: text("error_code"), errorLine: text("error_line"),
  coverJobId: text("cover_job_id"), coverFileId: text("cover_file_id"),
  fileId: text("file_id"), parentFileId: text("parent_file_id"), seed: integer("seed"), durationS: real("duration_s"), lrc: text("lrc"), timedWords: text("timed_words"),
  chosenAt: text("chosen_at"), createdAt: text("created_at").notNull(), updatedAt: text("updated_at").notNull(), hlc: text("hlc").notNull(),
}, (table) => [index("music_jobs_person_id_idx").on(table.personId), index("music_jobs_turn_id_idx").on(table.turnId),
  index("music_jobs_person_conversation_idx").on(table.personId, table.conversationId), index("music_jobs_file_id_idx").on(table.fileId)]);

// ACTIVITY-CLEAR-01: rows a person cleared from their own Activity list. Only hides the list row; the job and its files are untouched.
export const activityDismissals = sqliteTable("activity_dismissals", {
  personId: text("person_id").notNull().references(() => people.id),
  rowKey: text("row_key").notNull(),
  dismissedAt: text("dismissed_at").notNull(),
}, (table) => [primaryKey({ columns: [table.personId, table.rowKey] })]);

// CODE-API-01: durable daily usage for each person's coding allowance.
export const codingTokenUsage = sqliteTable("coding_token_usage", {
  personId: text("person_id").notNull().references(() => people.id),
  day: text("day").notNull(),
  tokens: integer("tokens").notNull(),
  updatedAt: text("updated_at").notNull(),
}, (table) => [primaryKey({ columns: [table.personId, table.day] })]);

// NEWS-04: hub-authored cached text, keyed by story and content band.
export const newsStorySummaries = sqliteTable("news_story_summaries", {
  storyId: text("story_id").notNull(),
  band: text("band").notNull(),
  summary: text("summary").notNull(),
  updatedAt: text("updated_at").notNull(),
  hlc: text("hlc").notNull(),
  provenance: text("provenance").notNull(),
}, (table) => [uniqueIndex("news_story_summaries_story_band_idx").on(table.storyId, table.band)]);

// MODEL-ADD-01 S3: chat models an admin added from a Hugging Face link, the
// same ModelCapabilities shape as a shipped record (record is its JSON, with
// origin "added", added_by and added_at inside it). The catalog reader merges
// these with the shipped list; nothing else reads this table.
export const addedModels = sqliteTable("added_models", {
  id: text("id").primaryKey(),
  record: text("record").notNull(),
  createdAt: text("created_at").notNull(),
  hlc: text("hlc").notNull(),
  provenance: text("provenance").notNull(),
});

export const worldPlaces = sqliteTable("world_places", {
  id: text("id").primaryKey(), person: text("person").notNull().references(() => people.id), name: text("name").notNull(), country: text("country").notNull(), zone: text("zone").notNull(), position: integer("position").notNull(), source: text("source").notNull(), createdAt: text("created_at").notNull(), updatedAt: text("updated_at").notNull(), deletedAt: text("deleted_at"), hlc: text("hlc").notNull(),
});
export const quickTimers = sqliteTable("quick_timers", {
  id: text("id").primaryKey(), person: text("person").notNull().references(() => people.id), name: text("name").notNull(), minutes: integer("minutes").notNull(), position: integer("position").notNull(), source: text("source").notNull(), createdAt: text("created_at").notNull(), updatedAt: text("updated_at").notNull(), deletedAt: text("deleted_at"), hlc: text("hlc").notNull(), defaultsInitialized: integer("defaults_initialized", { mode: "boolean" }).notNull().default(false),
});

export const toolAudit = sqliteTable("tool_audit", {
  id: text("id").primaryKey(),
  personId: text("person_id").notNull().references(() => people.id),
  tool: text("tool").notNull(),
  action: text("action").notNull(),
  decision: text("decision").notNull(),
  band: text("band").notNull(),
  count: integer("count").notNull().default(1),
  at: text("at").notNull(),
}, (table) => [index("tool_audit_person_at_idx").on(table.personId, table.at)]);

export const mailSendIntents = sqliteTable("mail_send_intents", {
  id: text("id").primaryKey(),
  personId: text("person_id").notNull().references(() => people.id),
  accountId: text("account_id").notNull(),
  messageId: text("message_id").notNull(),
  toJson: text("to_json").notNull(), // JSON array of bare recipient addresses; NO subject, NO body
  startedAt: text("started_at").notNull(),
  outcome: text("outcome"), // null until settled; then "sent" | "unknown" | "failed"
  settledAt: text("settled_at"),
}, (table) => [index("mail_send_intents_person_idx").on(table.personId, table.startedAt)]);

export const toolUndo = sqliteTable("tool_undo", {
  id: text("id").primaryKey(),
  personId: text("person_id").notNull().references(() => people.id),
  turnId: text("turn_id"),
  tool: text("tool").notNull(),
  action: text("action").notNull(),
  inverseJson: text("inverse_json").notNull(),
  expiresAt: text("expires_at").notNull(),
  usedAt: text("used_at"),
}, (table) => [index("tool_undo_person_idx").on(table.personId)]);

// ACTION-UNDO-01: the shared change journal. One row per approved write-class action, inserted before the action runs
// (status "pending") and finished with the restore recipe once it landed ("applied"). The body (snapshot, what, restore,
// taint bits) is stored encrypted in entry_encrypted: the bare row says a write happened, never what it said.
export const changeJournal = sqliteTable("change_journal", {
  id: text("id").primaryKey(),
  // Cascade: when a person goes, their journal entries go with them (the entry text is encrypted and useless without them).
  personId: text("person_id").notNull().references(() => people.id, { onDelete: "cascade" }),
  batchId: text("batch_id"),
  actionId: text("action_id").notNull(),
  tool: text("tool").notNull(),
  createdAt: text("created_at").notNull(),
  expiresAt: text("expires_at").notNull(),
  usedAt: text("used_at"),
  status: text("status").$type<"pending" | "applied">().notNull(),
  entryEncrypted: text("entry_encrypted").notNull(),
}, (table) => [index("change_journal_person_created_idx").on(table.personId, table.createdAt)]);

// CONN-INSTANCES-01: spec `integration` record (spec/schemas/integration.schema.json), one row per connected service
// instance. The pair (type, instance) is unique, tombstoned rows included, so a slug is never reused. The row never holds
// a secret: credential_ref names where the credentials center keeps it.
export const integrations = sqliteTable("integrations", {
  id: text("id").primaryKey(),
  type: text("type").notNull(),
  instance: text("instance").notNull(),
  label: text("label").notNull(),
  address: text("address").notNull(),
  credentialRef: text("credential_ref").notNull(),
  /** Per-type options as a JSON object of strings (Uptime Kuma: `status_page`). */
  options: text("options").notNull().default("{}"),
  enabled: integer("enabled", { mode: "boolean" }).notNull().default(true),
  deletedAt: text("deleted_at"),
  provenance: text("provenance").notNull(),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
  hlc: text("hlc").notNull(),
}, (table) => [uniqueIndex("integrations_type_instance_idx").on(table.type, table.instance)]);

// SCHED-02: spec `scheduled_task` record (spec/schemas/scheduled-task.schema.json), one row per thing a person asked to
// happen later: this slice stores device_action and scene tasks. `external_ref` is the opaque random id of the Home
// Assistant automation that runs the task and is never derived from `id`. Targets are `<instance>/<native id>`.
export const scheduledTasks = sqliteTable("scheduled_tasks", {
  id: text("id").primaryKey(),
  person: text("person").notNull(),
  kind: text("kind").notNull(),
  executor: text("executor").notNull(),
  onceAt: text("once_at"),
  time: text("time"),
  days: text("days"),
  zone: text("zone"),
  what: text("what").notNull(),
  enabled: integer("enabled", { mode: "boolean" }).notNull().default(true),
  state: text("state").notNull(),
  pausedReason: text("paused_reason"),
  externalRef: text("external_ref"),
  grantSnapshot: text("grant_snapshot").notNull(),
  deliverOn: text("deliver_on"),
  provenance: text("provenance").notNull(),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
  hlc: text("hlc").notNull(),
  deletedAt: text("deleted_at"),
  // PROJECT-DELIVERY-01: the person's own project a turn task's chat joins when it runs; Home-internal, not on the spec record.
  folderId: text("folder_id"),
  companionId: text("companion_id"),
  // HOME-10: the saved runtime skill (`rs-...`) this turn task applies when it runs; Home-internal, not on the spec record.
  skillId: text("skill_id"),
  // AUTO-04: what a repeating scheduled turn last delivered (a short hash and the text), whether to skip the quiet check, and its last run for the history.
  alwaysNotify: integer("always_notify", { mode: "boolean" }).notNull().default(false),
  lastResultHash: text("last_result_hash"),
  lastResultText: text("last_result_text"),
  lastRunAt: text("last_run_at"),
  lastOutcome: text("last_outcome"), // "notified" | "unchanged" | "failed"
}, (table) => [index("scheduled_tasks_person_idx").on(table.person), index("scheduled_tasks_external_ref_idx").on(table.externalRef)]);

// TEMPLATE-02: a template a person saved, in the spec's `media-template` shape (spec 0.1.458): the owner's key is `owner_person_id`, `shared_with` is "household" or absent
// (private), the rating is the stamp in `content_ratings` under the `template` kind (the record's `content_rating` is built from it), a saved template stores no Library
// files and no styles, and its cast is `cast_*` blanks in `prompt`. `settings` is the video sidecar of a bundled template (seconds, look, camera, orientation, level).
// `lock` is the source's own lock carried over ("on"), never made by being unchecked (C11).
export const savedTemplates = sqliteTable("saved_templates", {
  id: text("id").primaryKey(),
  ownerPersonId: text("owner_person_id").notNull().references(() => people.id),
  kind: text("kind").notNull(), // picture | video
  title: text("title").notNull(),
  summary: text("summary").notNull().default(""),
  category: text("category").notNull(),
  audience: text("audience").notNull(), // all-ages | adult-only, set from the stamp (X is adult-only)
  prompt: text("prompt").notNull(),
  settings: text("settings"), // JSON, video only
  aspect: text("aspect"),
  sharedWith: text("shared_with"), // null = private | "household"
  lock: text("lock"), // null | "on"
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
  hlc: text("hlc").notNull(),
  provenance: text("provenance").notNull(),
}, (table) => [index("saved_templates_owner_idx").on(table.ownerPersonId), index("saved_templates_shared_idx").on(table.sharedWith)]);

// RATE-INGEST-01 (RULES.md C9): the stored content rating of one item, written when the item arrives or by the ratings sweep.
// A reconstructible derived cache: lists read it, nothing rates on a request. `fingerprint` is what the rating was computed from.
export const contentRatings = sqliteTable("content_ratings", {
  subjectKind: text("subject_kind").notNull(), // media_item | shelf_item | attachment | creation
  subjectId: text("subject_id").notNull(),
  fingerprint: text("fingerprint").notNull(),
  rater: text("rater").notNull(),
  raterVersion: integer("rater_version").notNull(),
  level: text("level").notNull(),
  source: text("source").notNull(),
  reasons: text("reasons"), // JSON array
  label: text("label"), // JSON {system, value}
  ratedAt: text("rated_at").notNull(),
}, (table) => [
  primaryKey({ columns: [table.subjectKind, table.subjectId] }),
  index("content_ratings_kind_level_idx").on(table.subjectKind, table.level),
]);

// SETTINGS-AUDIT-01: spec `settings_change` record. One row per accepted owner or admin write of a safety-relevant
// setting. Rule 6a: the actor's role only, never a person id or name; a person-scope change names no person.
export const settingsChanges = sqliteTable("settings_changes", {
  id: text("id").primaryKey(),
  key: text("key").notNull(),
  scope: text("scope").notNull(),
  actorRole: text("actor_role").notNull(),
  value: text("value").notNull(),
  previous: text("previous"),
  direction: text("direction").notNull(),
  changedAt: text("changed_at").notNull(),
  hlc: text("hlc").notNull(),
}, (table) => [index("settings_changes_changed_at_idx").on(table.changedAt)]);

/** W3-B2: how far each linked mail account has been checked for replies. A uid only, no mail content; it goes with the account. */
export const replyAlertCursors = sqliteTable("reply_alert_cursors", {
  accountId: text("account_id").primaryKey().references(() => linkedAccounts.id, { onDelete: "cascade" }),
  lastUid: integer("last_uid").notNull(),
});

// CODE-12: configured MCP servers and administrator-reviewed tool pins.
export const mcpConnectors = sqliteTable("mcp_connectors", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  config: text("config", { mode: "json" }).$type<Record<string, unknown>>().notNull(),
  enabled: integer("enabled", { mode: "boolean" }).notNull().default(true),
  pins: text("pins", { mode: "json" }).$type<Record<string, string | { hash: string; read_only: boolean }>>().notNull().default({}),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
});

/** MN1: the last local day a person's morning note was written, so a restart never writes it twice. */
export const morningNoteRuns = sqliteTable("morning_note_runs", {
  personId: text("person_id").primaryKey().references(() => people.id, { onDelete: "cascade" }),
  day: text("day").notNull(),
});

/** AV7: the one short note a person's Code sessions keep about a project (spec coding-project-note). `textEncrypted` uses the household keystore. */
export const codingProjectNotes = sqliteTable("coding_project_notes", {
  id: text("id").primaryKey(),
  personId: text("person_id").notNull().references(() => people.id, { onDelete: "cascade" }),
  project: text("project").notNull(),
  textEncrypted: text("text_encrypted"),
  previousEncrypted: text("previous_encrypted"),
  sessionId: text("session_id").notNull(),
  updatedAt: text("updated_at").notNull(),
  deletedAt: text("deleted_at"),
  hlc: text("hlc").notNull(),
}, (table) => ({ onePerProject: uniqueIndex("coding_project_notes_person_project").on(table.personId, table.project) }));

/** P2-T6: one API key a person entered for a Code agent (Anthropic or OpenAI). `secretEncrypted` uses the household keystore; the hint is the public prefix and the length only. Never a login token: the claude and codex programs keep their own. */
export const codingCredentials = sqliteTable("coding_credentials", {
  id: text("id").primaryKey(),
  personId: text("person_id").notNull().references(() => people.id, { onDelete: "cascade" }),
  provider: text("provider").notNull(),
  kind: text("kind").notNull().default("api-key"),
  state: text("state").notNull().default("ready"),
  secretEncrypted: text("secret_encrypted").notNull(),
  hint: text("hint").notNull(),
  provenance: text("provenance").notNull(),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
  hlc: text("hlc").notNull(),
}, (table) => ({ onePerProvider: uniqueIndex("coding_credentials_person_provider").on(table.personId, table.provider) }));

/** P2-T6: one usage report from a Code agent (tokens and cost). Separate from `coding_token_usage` on purpose: that table is one daily token counter per person for the local coder's allowance and cannot say which agent, worker or session spent it, or what it cost., per person, worker and session; `parentSessionId` rolls a helper's use up to its parent. Numbers and short labels only. */
export const codingUsage = sqliteTable("coding_usage", {
  id: text("id").primaryKey(),
  personId: text("person_id").notNull().references(() => people.id, { onDelete: "cascade" }),
  sessionId: text("session_id").notNull(),
  parentSessionId: text("parent_session_id"),
  worker: text("worker").notNull(),
  agent: text("agent").notNull(),
  model: text("model").notNull(),
  inputTokens: integer("input_tokens").notNull(),
  outputTokens: integer("output_tokens").notNull(),
  cachedTokens: integer("cached_tokens").notNull().default(0),
  costUsd: real("cost_usd"),
  at: text("at").notNull(),
  provenance: text("provenance").notNull(),
  hlc: text("hlc").notNull(),
}, (table) => [index("coding_usage_person_at_idx").on(table.personId, table.at), index("coding_usage_session_idx").on(table.sessionId)]);

/** The last limit reading each outside coding program reported for a person (percentages and reset times only), so the usage bars survive a restart. Hub-only, never synced. `readAt` is when it was reported; the 24 hour expiry runs from it. */
export const codingLimitReadings = sqliteTable("coding_limit_readings", {
  id: text("id").primaryKey(),
  personId: text("person_id").notNull().references(() => people.id, { onDelete: "cascade" }),
  agent: text("agent", { enum: ["claude_code", "codex"] }).notNull(),
  reading: text("reading").notNull(),
  readAt: text("read_at").notNull(),
  provenance: text("provenance").notNull(),
  hlc: text("hlc").notNull(),
}, (table) => [uniqueIndex("coding_limit_readings_person_agent").on(table.personId, table.agent)]);

/** An outside agent an admin switched off for a person. Kept so that connecting or a saved key never turns it back on by itself. Hub-only, never synced. */
export const codingOutsideOffs = sqliteTable("coding_outside_offs", {
  id: text("id").primaryKey(),
  personId: text("person_id").notNull().references(() => people.id, { onDelete: "cascade" }),
  worker: text("worker").notNull(),
  changedAt: text("changed_at").notNull(),
  provenance: text("provenance").notNull(),
  hlc: text("hlc").notNull(),
}, (table) => [uniqueIndex("coding_outside_offs_person_worker").on(table.personId, table.worker)]);

/** P2-T3: sandbox ends the local coder owes (a stop or a destroy that has not finished). Hub-only operational queue, never synced, no person content. No foreign key and no cascade on purpose: a destroy must outlive the session purge. Destroy wins over stop. `lastError` is a short code only. */
export const codingSandboxEnds = sqliteTable("coding_sandbox_ends", {
  id: text("id").primaryKey(),
  sessionId: text("session_id").notNull().unique(),
  action: text("action", { enum: ["stop", "destroy"] }).notNull(),
  since: text("since").notNull(),
  attempts: integer("attempts").notNull().default(0),
  lastError: text("last_error"),
  provenance: text("provenance").notNull(),
  hlc: text("hlc").notNull(),
});

/** P2 admin audit (spec coding-outside-send): one send of a person's message to an outside coding agent. Counts only (bytes, attachments): never text, a path or a key (rule 6a). */
export const codingOutsideSends = sqliteTable("coding_outside_sends", {
  id: text("id").primaryKey(),
  personId: text("person_id").notNull().references(() => people.id, { onDelete: "cascade" }),
  sessionId: text("session_id").notNull(),
  worker: text("worker").notNull(),
  provider: text("provider").notNull(),
  bytes: integer("bytes").notNull(),
  attachments: integer("attachments").notNull().default(0),
  at: text("at").notNull(),
  provenance: text("provenance").notNull(),
  hlc: text("hlc").notNull(),
}, (table) => [index("coding_outside_sends_person_at_idx").on(table.personId, table.at), index("coding_outside_sends_session_idx").on(table.sessionId)]);

/** PRICEWATCH-01 (spec price-watch): one page one person watches for a price at or below their number. */
export const priceWatches = sqliteTable("price_watches", {
  id: text("id").primaryKey(),
  personId: text("person_id").notNull().references(() => people.id, { onDelete: "cascade" }),
  url: text("url").notNull(),
  label: text("label"),
  below: real("below").notNull(),
  currency: text("currency"),
  status: text("status").notNull(),
  failures: integer("failures").notNull(),
  observations: text("observations", { mode: "json" }).$type<{ at: string; price?: number; error?: string }[]>().notNull(),
  createdAt: text("created_at").notNull(),
  deletedAt: text("deleted_at"),
  provenance: text("provenance").notNull(),
  hlc: text("hlc").notNull(),
  companionId: text("companion_id"),
  pausedAt: text("paused_at"),
}, (table) => [index("price_watches_person_idx").on(table.personId)]);

/** WATCH-IN-WORDS-01: an adult's own mail/calendar watch. */
export const personalWatches = sqliteTable("personal_watches", {
  id: text("id").primaryKey(),
  personId: text("person_id").notNull().references(() => people.id, { onDelete: "cascade" }),
  source: text("source").notNull(),
  about: text("about").notNull(),
  from: text("from_filter"),
  status: text("status").notNull(),
  createdAt: text("created_at").notNull(),
  nextCheckAt: text("next_check_at").notNull(),
  authNoticeSentAt: text("auth_notice_sent_at"),
  notices: text("notices", { mode: "json" }).$type<{ finding: string; at: string }[]>().notNull(),
  // TASK-10: the person's own words for what to check, a short title, how often it checks and how many notices a day it may send.
  title: text("title"),
  whatToCheck: text("what_to_check"),
  everyHours: integer("every_hours").notNull().default(3),
  dailyCap: integer("daily_cap").notNull().default(3),
  lastCheckedAt: text("last_checked_at"),
  // COMP-03: the companion active in the chat turn that made this watch; null when none (a deleted one reads as none).
  companionId: text("companion_id"),
}, (table) => [index("personal_watches_person_idx").on(table.personId), index("personal_watches_due_idx").on(table.status, table.nextCheckAt)]);

/** INBOUND-TELEGRAM-01: a Telegram account one adult linked to their own profile (the numeric id only). Never synced. */
export const inboundBindings = sqliteTable("inbound_bindings", {
  externalId: text("external_id").primaryKey(),
  personId: text("person_id").notNull().references(() => people.id, { onDelete: "cascade" }),
  conversationId: text("conversation_id"),
  createdAt: text("created_at").notNull(),
});

/** Daily per-person counters for work performed while nobody is waiting. */
export const unattendedUsage = sqliteTable("unattended_usage", {
  id: text("id").primaryKey(),
  personId: text("person_id").notNull().references(() => people.id, { onDelete: "cascade" }),
  day: text("day").notNull(),
  modelCalls: integer("model_calls").notNull().default(0),
  minutes: integer("minutes").notNull().default(0),
  pages: integer("pages").notNull().default(0),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
  provenance: text("provenance").notNull(),
  hlc: text("hlc").notNull(),
}, (table) => [uniqueIndex("unattended_usage_person_day_unique").on(table.personId, table.day)]);

/** The next Telegram update to ask for, so a restart never replays a message. One row. */
export const inboundCursor = sqliteTable("inbound_cursor", {
  id: integer("id").primaryKey(),
  nextUpdate: integer("next_update").notNull(),
});

/** ERRAND-01 (spec errand). `found` is the working copy of the search results between the look and compare steps. */
export const errands = sqliteTable("errands", {
  id: text("id").primaryKey(),
  personId: text("person_id").notNull().references(() => people.id, { onDelete: "cascade" }),
  goal: text("goal").notNull(),
  status: text("status").notNull(),
  step: text("step").notNull(),
  choices: text("choices", { mode: "json" }).$type<{ title: string; detail?: string; url: string }[]>().notNull(),
  found: text("found", { mode: "json" }).$type<{ title: string; url: string; text: string }[]>().notNull(),
  question: text("question"),
  pendingAnswer: text("pending_answer"),
  waitStartedAt: text("wait_started_at"),
  waitedMs: integer("waited_ms").notNull().default(0),
  link: text("link"),
  error: text("error"),
  budget: text("budget", { mode: "json" }).$type<{ steps_max: number; model_calls_max: number; deadline: string }>().notNull(),
  used: text("used", { mode: "json" }).$type<{ steps: number; model_calls: number }>().notNull(),
  /** Slice 10: for an errand that ends in a phone call. The hub never dials; `outcome` is what the person typed afterwards. */
  callSheet: text("call_sheet", { mode: "json" }).$type<{ phone: string | null; hours: string; script: string; outcome: string | null }>(),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
  deletedAt: text("deleted_at"),
  provenance: text("provenance").notNull(),
  hlc: text("hlc").notNull(),
  companionId: text("companion_id"),
  /** TASK-07: `step_done_at` and `asked` are additive JSON keys (no migration): when each step finished and every question with its answer. */
  planState: text("plan_state", { mode: "json" }).$type<{ steps: string[]; progress: number; result: string | null; step_done_at?: string[]; asked?: { question: string; asked_at: string; answer: string | null; answered_at: string | null }[]; acted?: { step: number; line: string; read_back: string }[]; reads?: { step: number; at: string; where: string; verb: string; bytes: number; refused?: string }[]; searched?: string[] } | null>(),
  result: text("result"),
  /** HOME-02: "private" (its owner only, the default), "adults" (every adult in the household) or "family" (adults, and children may read it). Set once, by the adult who starts it. */
  visibility: text("visibility", { enum: ["private", "adults", "family"] }).notNull().default("private"),
});

// HOME-08: files are the note truth; these tables are a rebuildable index except proposals.
export const notes = sqliteTable("notes", {
  id: text("id").primaryKey(), noteKey: text("note_key"), vaultScope: text("vault_scope").notNull(), ownerPersonId: text("owner_person_id"), path: text("path").notNull(), title: text("title").notNull(), contentHash: text("content_hash").notNull(), childDisclosure: text("child_disclosure").notNull().default("adult_only"), mtime: integer("mtime").notNull(), indexedAt: text("indexed_at").notNull(),
}, (table) => [
  uniqueIndex("notes_vault_path").on(table.vaultScope, sql`coalesce(${table.ownerPersonId}, '')`, table.path),
  uniqueIndex("notes_vault_key").on(table.vaultScope, sql`coalesce(${table.ownerPersonId}, '')`, table.noteKey),
]);
export const noteChunks = sqliteTable("note_chunks", {
  id: text("id").primaryKey(), noteId: text("note_id").notNull().references(() => notes.id, { onDelete: "cascade" }), ordinal: integer("ordinal").notNull(), heading: text("heading").notNull(), text: text("text").notNull(),
}, (table) => [uniqueIndex("note_chunks_note_ordinal").on(table.noteId, table.ordinal)]);
export const noteEmbeddings = sqliteTable("note_embeddings", { chunkId: text("chunk_id").primaryKey().references(() => noteChunks.id, { onDelete: "cascade" }), model: text("model").notNull(), vector: blob("vector", { mode: "buffer" }).notNull() });
export const noteLinks = sqliteTable("note_links", { id: text("id").primaryKey(), fromNoteId: text("from_note_id").notNull().references(() => notes.id, { onDelete: "cascade" }), targetText: text("target_text").notNull(), resolvedNoteId: text("resolved_note_id").references(() => notes.id, { onDelete: "set null" }) });
export const noteIndexQueue = sqliteTable("note_index_queue", { path: text("path").primaryKey(), vaultScope: text("vault_scope").notNull(), ownerPersonId: text("owner_person_id"), attempts: integer("attempts").notNull().default(0), queuedAt: text("queued_at").notNull(), lastError: text("last_error") });
export const noteProposals = sqliteTable("note_proposals", { id: text("id").primaryKey(), noteId: text("note_id").references(() => notes.id, { onDelete: "set null" }), vaultScope: text("vault_scope").notNull(), ownerPersonId: text("owner_person_id"), authorPersonId: text("author_person_id").notNull().references(() => people.id), actedFor: text("acted_for").notNull().references(() => people.id), patch: text("patch").notNull(), baseHash: text("base_hash"), status: text("status").notNull(), createdAt: text("created_at").notNull(), proposerTurnId: text("proposer_turn_id"), summary: text("summary").notNull().default(""), decidedAt: text("decided_at") }, (table) => [index("note_proposals_status_owner").on(table.status, table.vaultScope, table.ownerPersonId)]);

// HOME-07: a guided session holds "step N of M" for one conversation across turns. Home-only runtime state (no spec shape): the
// package supplies the steps when it starts one. At most one open (running or paused) session per conversation, enforced by the index.
// `pending_advance_turn` is a request from the guided_step tool; it applies only once that turn's answer is stored (lib/guidedSessionStore.ts).
export const guidedSessions = sqliteTable("guided_sessions", {
  id: text("id").primaryKey(),
  conversationId: text("conversation_id").notNull().references(() => conversations.id, { onDelete: "cascade" }),
  personId: text("person_id").notNull().references(() => people.id),
  packageId: text("package_id").notNull(),
  title: text("title").notNull(),
  totalSteps: integer("total_steps").notNull(),
  currentStep: integer("current_step").notNull(),
  steps: text("steps").notNull(),
  state: text("state", { enum: ["running", "paused", "done", "cancelled"] }).notNull(),
  pendingAdvanceTurn: text("pending_advance_turn"),
  provenance: text("provenance").notNull(),
  hlc: text("hlc").notNull(),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
}, (t) => [uniqueIndex("guided_sessions_one_open_idx").on(t.conversationId).where(sql`state IN ('running', 'paused')`)]);

/** TASK-05: what a person lets one scheduled task do without asking. One row per kind; `uses_left` counts down, `expires_at` ends it, `revoked_at` stops it at once. */
export const taskGrants = sqliteTable("task_grants", {
  id: text("id").primaryKey(),
  personId: text("person_id").notNull().references(() => people.id, { onDelete: "cascade" }),
  taskId: text("task_id").notNull().references(() => scheduledTasks.id, { onDelete: "cascade" }),
  kind: text("kind").notNull(),
  usesMax: integer("uses_max").notNull(),
  usesLeft: integer("uses_left").notNull(),
  expiresAt: text("expires_at").notNull(),
  scopeNote: text("scope_note").notNull(),
  revokedAt: text("revoked_at"),
  provenance: text("provenance").notNull(),
  hlc: text("hlc").notNull(),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
}, (t) => [index("task_grants_task_idx").on(t.taskId)]);

/** HOME-03: what a person lets one free-form errand do on the house, without asking. `scope` is a JSON list of the scene names given at hand-off. */
export const errandGrants = sqliteTable("errand_grants", {
  id: text("id").primaryKey(),
  personId: text("person_id").notNull().references(() => people.id, { onDelete: "cascade" }),
  errandId: text("errand_id").notNull().references(() => errands.id, { onDelete: "cascade" }),
  kind: text("kind").notNull(),
  scope: text("scope", { mode: "json" }).$type<string[]>().notNull(),
  usesMax: integer("uses_max").notNull(),
  usesLeft: integer("uses_left").notNull(),
  expiresAt: text("expires_at").notNull(),
  revokedAt: text("revoked_at"),
  provenance: text("provenance").notNull(),
  hlc: text("hlc").notNull(),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
}, (t) => [index("errand_grants_errand_idx").on(t.errandId)]);

/** TASK-05: one row per action a grant let a task do, in plain words, so the task page can list it and offer Undo. */
export const taskGrantUses = sqliteTable("task_grant_uses", {
  id: text("id").primaryKey(),
  grantId: text("grant_id").notNull().references(() => taskGrants.id, { onDelete: "cascade" }),
  personId: text("person_id").notNull().references(() => people.id, { onDelete: "cascade" }),
  taskId: text("task_id").notNull(),
  kind: text("kind").notNull(),
  summary: text("summary").notNull(),
  turnId: text("turn_id"),
  provenance: text("provenance").notNull(),
  hlc: text("hlc").notNull(),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
}, (t) => [index("task_grant_uses_task_idx").on(t.taskId)]);

// HOME-11: household mini apps that keep data. A tracker is a small table the household (or one person) keeps: ordered typed columns
// (JSON: [{ id, name, kind }], kind text | number | check | date | person) and rows of cell values keyed by column id. Home-only records
// with id, provenance ("hub" or "chat") and clock stamp from the first write; deletes are soft so a removed row can be brought back (Undo).
// A personal tracker belongs to `owner_person_id` alone (not even an admin reads it); a household one is read by everyone.
export const trackers = sqliteTable("trackers", {
  id: text("id").primaryKey(),
  scope: text("scope", { enum: ["household", "person"] }).notNull(),
  ownerPersonId: text("owner_person_id").notNull().references(() => people.id),
  title: text("title").notNull(),
  columns: text("columns").notNull(),
  // CHORES-01: how often the check boxes start again. Null never. Nothing is reset: a box reads as ticked only for a tick in this period.
  repeat: text("repeat", { enum: ["daily", "weekly"] }),
  provenance: text("provenance").notNull(),
  hlc: text("hlc").notNull(),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
  deletedAt: text("deleted_at"),
}, (t) => [index("trackers_owner_idx").on(t.ownerPersonId)]);

export const trackerRows = sqliteTable("tracker_rows", {
  id: text("id").primaryKey(),
  trackerId: text("tracker_id").notNull().references(() => trackers.id, { onDelete: "cascade" }),
  position: integer("position").notNull(),
  cells: text("cells").notNull(),
  provenance: text("provenance").notNull(),
  hlc: text("hlc").notNull(),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
  deletedAt: text("deleted_at"),
}, (t) => [index("tracker_rows_tracker_idx").on(t.trackerId, t.position)]);

// Who ticked a check cell, and when (spec record TrackerTick, spec-v0.1.609). Append-only: a tick is never edited or deleted, an untick is
// another row with the cleared value. `tracker_id` is the access scope for reads; `person_id` comes from the session, never a request body.
export const trackerTicks = sqliteTable("tracker_ticks", {
  id: text("id").primaryKey(),
  trackerId: text("tracker_id").notNull().references(() => trackers.id, { onDelete: "cascade" }),
  rowId: text("row_id").notNull(),
  columnId: text("column_id").notNull(),
  value: text("value").notNull(),
  personId: text("person_id").notNull().references(() => people.id),
  provenance: text("provenance").notNull(),
  hlc: text("hlc").notNull(),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
}, (t) => [index("tracker_ticks_tracker_idx").on(t.trackerId, t.hlc)]);

// CODE-PROJECT-01 (Phase 2 track 7, decision 13): a Project is a folder or repository on a named computer that Home owns, and a Worktree is one session's own
// checkout of it on its own branch. `computer_id` is null for this hub (the only computer Home runs git on today); `path` is the stored form `projects/<relative>`
// (lib/codingImportRoots.ts), never an absolute path. Removing a project forgets the record and never deletes the person's folder.
export const codingProjects = sqliteTable("coding_projects", {
  id: text("id").primaryKey(),
  personId: text("person_id").notNull().references(() => people.id),
  computerId: text("computer_id").references(() => codingComputers.id),
  name: text("name").notNull(),
  kind: text("kind", { enum: ["folder", "repo"] }).notNull(),
  path: text("path").notNull(),
  /** The repository's `origin` address with any user name or password taken out. */
  remoteUrl: text("remote_url"),
  defaultBranch: text("default_branch").notNull(),
  createdAt: text("created_at").notNull(),
  provenance: text("provenance").notNull(),
  hlc: text("hlc").notNull(),
  updatedAt: text("updated_at").notNull(),
}, (t) => [uniqueIndex("coding_projects_person_path_idx").on(t.personId, t.path), index("coding_projects_person_idx").on(t.personId)]);

export const codingWorktrees = sqliteTable("coding_worktrees", {
  id: text("id").primaryKey(),
  projectId: text("project_id").notNull().references(() => codingProjects.id, { onDelete: "cascade" }),
  personId: text("person_id").notNull().references(() => people.id),
  /** The Code session working in it, when one is. No foreign key: a session can be deleted while its worktree still holds work. */
  sessionId: text("session_id"),
  branch: text("branch").notNull(),
  baseBranch: text("base_branch").notNull(),
  state: text("state", { enum: ["active", "finished", "removed"] }).notNull(),
  /** Snapshots of the worktree (files, untracked ones included) kept as git refs in the project's repository, newest last. */
  checkpoints: text("checkpoints", { mode: "json" }).$type<{ id: string; at: string; label: string; files: number; head: string; commit: string }[]>().notNull().default([]),
  pushedAt: text("pushed_at"),
  createdAt: text("created_at").notNull(),
  finishedAt: text("finished_at"),
  removedAt: text("removed_at"),
  provenance: text("provenance").notNull(),
  hlc: text("hlc").notNull(),
  updatedAt: text("updated_at").notNull(),
}, (t) => [index("coding_worktrees_project_idx").on(t.projectId), index("coding_worktrees_session_idx").on(t.sessionId)]);

/** CODE-PR-04 (docs/design/code-pr-ci-loop-2026-12-25.md 3.1): the one place a coding chat's pull request lives (spec coding-pull-request). Owner only. A worktree's pull request
 *  carries the worktree id (and its session's id when it has one); an older hosted-repo session's carries only the session id. No token is ever here: the connection holds it. */
export const codingPullRequests = sqliteTable("coding_pull_requests", {
  id: text("id").primaryKey(),
  personId: text("person_id").notNull().references(() => people.id),
  sessionId: text("session_id"),
  worktreeId: text("worktree_id"),
  /** The git connection the pull request was opened through. No foreign key: revoking the connection wipes its token, not this record. */
  connectionId: text("connection_id").notNull(),
  hostKind: text("host_kind", { enum: ["github", "gitea"] }).notNull(),
  number: integer("number").notNull(),
  url: text("url").notNull(),
  draft: integer("draft", { mode: "boolean" }).notNull(),
  state: text("state", { enum: ["open", "merged", "closed"] }).notNull().default("open"),
  /** The commit the pull request was last pushed at; null for a value copied from an old session row, which never recorded it. */
  headSha: text("head_sha"),
  /** Summary of the host's checks, spec coding-pull-request.checks without `checked_at` (that is the column below). */
  checks: text("checks", { mode: "json" }).$type<{ state: "none" | "pending" | "passing" | "failing" | "unknown"; items: { name: string; state: "pending" | "passing" | "failing" | "skipped" | "unknown"; link?: string }[] }>().notNull().default({ state: "none", items: [] }),
  /** When the host was last read for this pull request; null until the first read. */
  checkedAt: text("checked_at"),
  fixAttempts: integer("fix_attempts").notNull().default(0),
  /** CODE-PR-07: when the owner turned "Fix failing checks by itself" on for this pull request (epoch ms); null is off. Bound to this row, so a different pull request never inherits it; every end of the watch clears it. */
  autoFixOnAt: integer("auto_fix_on_at"),
  createdAt: text("created_at").notNull(),
  provenance: text("provenance").notNull(),
  hlc: text("hlc").notNull(),
  updatedAt: text("updated_at").notNull(),
}, (t) => [uniqueIndex("coding_pull_requests_person_url_idx").on(t.personId, t.url), index("coding_pull_requests_session_idx").on(t.sessionId), index("coding_pull_requests_worktree_idx").on(t.worktreeId)]);

// HOME-09: a goal is one person's own (an adult's, or a teen's that no one else sees): a title, one sentence of why, an optional target
// date and an optional daily practice (one line and a time). The practice is logged in a personal tracker (`practice_tracker_id`, HOME-11)
// and nudged by one turn schedule (`practice_task_id`). Deletes are soft so Undo works. A review is a guided session (HOME-07) in its own chat;
// when it finishes, the person's replies are saved as `answers` (JSON [{ title, answer }]) and the row becomes a dated note on the goal.
export const goals = sqliteTable("goals", {
  id: text("id").primaryKey(),
  personId: text("person_id").notNull().references(() => people.id),
  title: text("title").notNull(),
  why: text("why").notNull(),
  targetDate: text("target_date"),
  practice: text("practice"),
  practiceTime: text("practice_time"),
  status: text("status", { enum: ["active", "paused", "done"] }).notNull(),
  practiceTrackerId: text("practice_tracker_id"),
  practiceTaskId: text("practice_task_id"),
  provenance: text("provenance").notNull(),
  hlc: text("hlc").notNull(),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
  deletedAt: text("deleted_at"),
}, (t) => [index("goals_person_idx").on(t.personId)]);

export const goalReviews = sqliteTable("goal_reviews", {
  id: text("id").primaryKey(),
  goalId: text("goal_id").notNull().references(() => goals.id, { onDelete: "cascade" }),
  personId: text("person_id").notNull().references(() => people.id),
  conversationId: text("conversation_id").notNull(),
  sessionId: text("session_id").notNull(),
  state: text("state", { enum: ["open", "saved", "stopped"] }).notNull(),
  answers: text("answers").notNull(),
  provenance: text("provenance").notNull(),
  hlc: text("hlc").notNull(),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
}, (t) => [index("goal_reviews_goal_idx").on(t.goalId, t.createdAt)]);

/** MONEY-01: a person's own monthly limit for one category (spec money-budget). Local only: no bank connection feeds it. */
export const moneyBudgets = sqliteTable("money_budgets", {
  id: text("id").primaryKey(),
  personId: text("person_id").notNull().references(() => people.id, { onDelete: "cascade" }),
  category: text("category").notNull(),
  monthlyCents: integer("monthly_cents").notNull(),
  currency: text("currency").notNull(),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
  deletedAt: text("deleted_at"),
  provenance: text("provenance").notNull(),
  hlc: text("hlc").notNull(),
}, (table) => [index("money_budgets_person_idx").on(table.personId)]);

/** MONEY-01: one expense a person said yes to on a card (spec money-expense). */
export const moneyExpenses = sqliteTable("money_expenses", {
  id: text("id").primaryKey(),
  personId: text("person_id").notNull().references(() => people.id, { onDelete: "cascade" }),
  category: text("category").notNull(),
  amountCents: integer("amount_cents").notNull(),
  currency: text("currency").notNull(),
  note: text("note"),
  spentOn: text("spent_on").notNull(),
  createdAt: text("created_at").notNull(),
  deletedAt: text("deleted_at"),
  provenance: text("provenance").notNull(),
  hlc: text("hlc").notNull(),
}, (table) => [index("money_expenses_person_idx").on(table.personId, table.spentOn)]);

// CARE-CARD-01: the emergency and allergy card of a person or pet (spec care-card). Everything medical, the contacts and the notes are
// one sealed value (lib/secrets.ts); only who it is about and who may read it are in the clear. One live card per entity.
export const careCards = sqliteTable("care_cards", {
  id: text("id").primaryKey(),
  entityId: text("entity_id").notNull().references(() => entities.id),
  shared: integer("shared", { mode: "boolean" }).notNull().default(false),
  sealed: text("sealed"), // encrypted JSON; cleared when the card is deleted
  source: text("source").notNull(),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
  deletedAt: text("deleted_at"),
  hlc: text("hlc").notNull(),
}, (table) => [uniqueIndex("care_cards_entity_live").on(table.entityId).where(sql`deleted_at IS NULL`)]);

// The diary: one row per day that had something notable, as plain lines built from what Home already records. No audio or pictures. Admins only; deleted after 7 days.
export const diaryEntries = sqliteTable("diary_entries", {
  day: text("day").primaryKey(),
  lines: text("lines").notNull(), // JSON string[]
  createdAt: text("created_at").notNull(),
  hlc: text("hlc").notNull(),
});

// SERVICE-WALL-02: persisted service stop signal, stored with the exact ServiceWall fields.
export const serviceWalls = sqliteTable("service_walls", {
  id: text("id").primaryKey(),
  serviceId: text("service_id").notNull().unique(),
  exitId: text("exit_id").notNull(),
  signal: text("signal").notNull(),
  since: text("since").notNull(),
  until: text("until").notNull(),
  createdAt: text("created_at").notNull(),
  hlc: text("hlc").notNull(),
  provenance: text("provenance").notNull(),
});
