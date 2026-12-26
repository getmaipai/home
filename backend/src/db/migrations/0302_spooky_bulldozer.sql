CREATE TABLE `coding_credentials` (
	`id` text PRIMARY KEY NOT NULL,
	`person_id` text NOT NULL,
	`provider` text NOT NULL,
	`kind` text DEFAULT 'api-key' NOT NULL,
	`state` text DEFAULT 'ready' NOT NULL,
	`secret_encrypted` text NOT NULL,
	`hint` text NOT NULL,
	`provenance` text NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`hlc` text NOT NULL,
	FOREIGN KEY (`person_id`) REFERENCES `people`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `coding_credentials_person_provider` ON `coding_credentials` (`person_id`,`provider`);--> statement-breakpoint
CREATE TABLE `coding_usage` (
	`id` text PRIMARY KEY NOT NULL,
	`person_id` text NOT NULL,
	`session_id` text NOT NULL,
	`parent_session_id` text,
	`worker` text NOT NULL,
	`agent` text NOT NULL,
	`model` text NOT NULL,
	`input_tokens` integer NOT NULL,
	`output_tokens` integer NOT NULL,
	`cached_tokens` integer DEFAULT 0 NOT NULL,
	`cost_usd` real,
	`at` text NOT NULL,
	`provenance` text NOT NULL,
	`hlc` text NOT NULL,
	FOREIGN KEY (`person_id`) REFERENCES `people`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `coding_usage_person_at_idx` ON `coding_usage` (`person_id`,`at`);--> statement-breakpoint
CREATE INDEX `coding_usage_session_idx` ON `coding_usage` (`session_id`);