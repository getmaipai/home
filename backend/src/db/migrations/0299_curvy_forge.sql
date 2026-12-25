CREATE TABLE `urgent_contexts` (
	`context_key` text PRIMARY KEY NOT NULL,
	`false_alarms` integer DEFAULT 0 NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `urgent_events` (
	`id` text PRIMARY KEY NOT NULL,
	`kind` text NOT NULL,
	`state` text NOT NULL,
	`subject_person_id` text,
	`device_id` text,
	`area` text DEFAULT '' NOT NULL,
	`context_key` text NOT NULL,
	`evidence` text NOT NULL,
	`notify_count` integer DEFAULT 0 NOT NULL,
	`last_notify_at_ms` integer,
	`first_cue_at_ms` integer NOT NULL,
	`last_cue_at_ms` integer NOT NULL,
	`false_alarm_at` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `urgent_events_kind_idx` ON `urgent_events` (`kind`,`last_cue_at_ms`);--> statement-breakpoint
CREATE TABLE `urgent_kind_config` (
	`kind` text PRIMARY KEY NOT NULL,
	`enabled` integer DEFAULT true NOT NULL,
	`level` text,
	`recipients` text,
	`threshold_raise` real DEFAULT 0 NOT NULL,
	`updated_at` text NOT NULL
);
