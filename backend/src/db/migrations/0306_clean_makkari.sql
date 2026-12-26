CREATE TABLE `coding_pull_requests` (
	`id` text PRIMARY KEY NOT NULL,
	`person_id` text NOT NULL,
	`session_id` text,
	`worktree_id` text,
	`connection_id` text NOT NULL,
	`host_kind` text NOT NULL,
	`number` integer NOT NULL,
	`url` text NOT NULL,
	`draft` integer NOT NULL,
	`state` text DEFAULT 'open' NOT NULL,
	`head_sha` text,
	`checks` text DEFAULT '{"state":"none","items":[]}' NOT NULL,
	`checked_at` text,
	`fix_attempts` integer DEFAULT 0 NOT NULL,
	`auto_fix_on_at` integer,
	`created_at` text NOT NULL,
	`provenance` text NOT NULL,
	`hlc` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`person_id`) REFERENCES `people`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `coding_pull_requests_person_url_idx` ON `coding_pull_requests` (`person_id`,`url`);--> statement-breakpoint
CREATE INDEX `coding_pull_requests_session_idx` ON `coding_pull_requests` (`session_id`);--> statement-breakpoint
CREATE INDEX `coding_pull_requests_worktree_idx` ON `coding_pull_requests` (`worktree_id`);--> statement-breakpoint
-- CODE-PR-04: every pull request a session already holds moves into the table. The session column stays and nothing writes it afterwards; a later migration drops it.
INSERT INTO `coding_pull_requests` (`id`, `person_id`, `session_id`, `connection_id`, `host_kind`, `number`, `url`, `draft`, `state`, `checks`, `fix_attempts`, `created_at`, `provenance`, `hlc`, `updated_at`)
SELECT 'cpr-' || lower(hex(randomblob(6))), `person_id`, `id`, json_extract(`repo`, '$.connection_id'), json_extract(`repo`, '$.kind'), json_extract(`pull_request`, '$.number'), json_extract(`pull_request`, '$.url'),
  CASE WHEN json_extract(`pull_request`, '$.draft') THEN 1 ELSE 0 END, 'open', '{"state":"none","items":[]}', 0, `created_at`, 'Copied from the session pull request', `hlc`, `created_at`
FROM `coding_sessions`
WHERE `pull_request` IS NOT NULL AND json_extract(`repo`, '$.kind') IN ('github', 'gitea') AND json_extract(`repo`, '$.connection_id') IS NOT NULL
  AND json_extract(`pull_request`, '$.number') IS NOT NULL AND json_extract(`pull_request`, '$.url') IS NOT NULL;
