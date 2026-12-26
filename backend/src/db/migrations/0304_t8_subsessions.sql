CREATE TABLE `coding_helpers` (
	`id` text PRIMARY KEY NOT NULL,
	`session_id` text NOT NULL,
	`person_id` text NOT NULL,
	`helper_id` text NOT NULL,
	`name` text NOT NULL,
	`task` text,
	`state` text NOT NULL,
	`summary` text,
	`child_session_id` text,
	`started_at` text NOT NULL,
	`ended_at` text,
	`provenance` text NOT NULL,
	`hlc` text NOT NULL,
	FOREIGN KEY (`session_id`) REFERENCES `coding_sessions`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`person_id`) REFERENCES `people`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `coding_helpers_session_helper_idx` ON `coding_helpers` (`session_id`,`helper_id`);--> statement-breakpoint
ALTER TABLE `coding_sessions` ADD `parent_session_id` text;--> statement-breakpoint
ALTER TABLE `coding_sessions` ADD `parent_kind` text;--> statement-breakpoint
ALTER TABLE `coding_sessions` ADD `model` text;--> statement-breakpoint
ALTER TABLE `coding_sessions` ADD `effort` text;--> statement-breakpoint
CREATE INDEX `coding_sessions_parent_idx` ON `coding_sessions` (`parent_session_id`);--> statement-breakpoint
-- Phase 1 seeded a sub-session's parent and agent kind in two keys of the session's ledger JSON. Move them to the real columns. A parent that is not a row here is left null (never a dangling link); the ledger keys stay as they were.
UPDATE `coding_sessions` SET `parent_session_id` = json_extract(`ledger`, '$.parent_session_id'), `parent_kind` = CASE json_extract(`ledger`, '$.agent_kind') WHEN 'claude_helper' THEN 'helper' ELSE 'delegate' END WHERE json_type(`ledger`, '$.parent_session_id') = 'text' AND json_extract(`ledger`, '$.parent_session_id') <> `id` AND json_extract(`ledger`, '$.parent_session_id') IN (SELECT `id` FROM `coding_sessions`);
