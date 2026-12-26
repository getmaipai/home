ALTER TABLE `memory_records` ADD `discretion` integer;--> statement-breakpoint
ALTER TABLE `memory_records` ADD `discretion_topics` text;--> statement-breakpoint
ALTER TABLE `memory_records` ADD `source_kind` text;--> statement-breakpoint
ALTER TABLE `memory_records` ADD `discretion_owner` text;--> statement-breakpoint
ALTER TABLE `memory_records` ADD `audience` text;--> statement-breakpoint
ALTER TABLE `memory_records` ADD `subjects` text;--> statement-breakpoint
ALTER TABLE `memory_records` ADD `release_at` text;--> statement-breakpoint
ALTER TABLE `memory_records` ADD `fades_at` text;--> statement-breakpoint
ALTER TABLE `memory_records` ADD `label_source` text;--> statement-breakpoint
ALTER TABLE `memory_records` ADD `last_seen_at` text;--> statement-breakpoint
CREATE TABLE `discretion_log` (
	`id` text PRIMARY KEY NOT NULL,
	`owner` text NOT NULL,
	`kind` text NOT NULL,
	`at` text NOT NULL,
	`memory_id` text,
	`surface` text,
	`listener_classes` text,
	`reasoning` text,
	`fades_at` text,
	`alert_kind` text
);--> statement-breakpoint
CREATE INDEX `discretion_log_owner_idx` ON `discretion_log` (`owner`,`at`);--> statement-breakpoint
CREATE TABLE `discretion_topic_entries` (
	`id` text PRIMARY KEY NOT NULL,
	`topic_json` text NOT NULL,
	`scope` text NOT NULL,
	`person_id` text,
	`status` text NOT NULL,
	`proposed_by` text NOT NULL,
	`decided_by` text,
	`created_at` text NOT NULL,
	`decided_at` text
);
