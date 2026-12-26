ALTER TABLE `coding_sessions` ADD `worker` text;--> statement-breakpoint
ALTER TABLE `coding_sessions` ADD `worker_model` text;--> statement-breakpoint
ALTER TABLE `coding_sessions` ADD `effort` text;
--> statement-breakpoint
CREATE TABLE `coding_sandbox_ends` (
	`id` text PRIMARY KEY NOT NULL,
	`session_id` text NOT NULL,
	`action` text NOT NULL,
	`since` text NOT NULL,
	`attempts` integer DEFAULT 0 NOT NULL,
	`last_error` text,
	`provenance` text NOT NULL,
	`hlc` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `coding_sandbox_ends_session_id_unique` ON `coding_sandbox_ends` (`session_id`);
