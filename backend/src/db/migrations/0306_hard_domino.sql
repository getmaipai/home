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
	`created_at` text NOT NULL,
	`provenance` text NOT NULL,
	`hlc` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`person_id`) REFERENCES `people`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `coding_pull_requests_person_url_idx` ON `coding_pull_requests` (`person_id`,`url`);--> statement-breakpoint
CREATE INDEX `coding_pull_requests_session_idx` ON `coding_pull_requests` (`session_id`);--> statement-breakpoint
CREATE INDEX `coding_pull_requests_worktree_idx` ON `coding_pull_requests` (`worktree_id`);