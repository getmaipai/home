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
-- The table is unique on (person, address): when several sessions of one person hold the same address, the most recently updated session (then the highest id) owns the row.
INSERT INTO `coding_pull_requests` (`id`, `person_id`, `session_id`, `connection_id`, `host_kind`, `number`, `url`, `draft`, `state`, `checks`, `fix_attempts`, `created_at`, `provenance`, `hlc`, `updated_at`)
SELECT 'cpr-' || lower(hex(randomblob(6))), s.`person_id`, s.`id`, json_extract(s.`repo`, '$.connection_id'), json_extract(s.`repo`, '$.kind'), json_extract(s.`pull_request`, '$.number'), json_extract(s.`pull_request`, '$.url'),
  CASE WHEN json_extract(s.`pull_request`, '$.draft') THEN 1 ELSE 0 END, 'open', '{"state":"none","items":[]}', 0, s.`created_at`, 'Copied from the session pull request', s.`hlc`, s.`created_at`
FROM `coding_sessions` s
WHERE s.`pull_request` IS NOT NULL AND json_extract(s.`repo`, '$.kind') IN ('github', 'gitea') AND json_extract(s.`repo`, '$.connection_id') IS NOT NULL
  AND json_extract(s.`pull_request`, '$.number') IS NOT NULL AND json_extract(s.`pull_request`, '$.url') IS NOT NULL
  AND s.`id` = (
    SELECT t.`id` FROM `coding_sessions` t
    WHERE t.`person_id` = s.`person_id` AND t.`pull_request` IS NOT NULL AND json_extract(t.`pull_request`, '$.url') = json_extract(s.`pull_request`, '$.url')
      AND json_extract(t.`repo`, '$.kind') IN ('github', 'gitea') AND json_extract(t.`repo`, '$.connection_id') IS NOT NULL AND json_extract(t.`pull_request`, '$.number') IS NOT NULL
    ORDER BY t.`updated_at` DESC, t.`id` DESC LIMIT 1
  );
