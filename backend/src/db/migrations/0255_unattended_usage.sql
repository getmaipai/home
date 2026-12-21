CREATE TABLE `unattended_usage` (
	`id` text PRIMARY KEY NOT NULL,
	`person_id` text NOT NULL REFERENCES `people`(`id`) ON DELETE CASCADE,
	`day` text NOT NULL,
	`model_calls` integer DEFAULT 0 NOT NULL,
	`minutes` integer DEFAULT 0 NOT NULL,
	`pages` integer DEFAULT 0 NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`provenance` text NOT NULL,
	`hlc` text NOT NULL
);
CREATE UNIQUE INDEX `unattended_usage_person_day_unique` ON `unattended_usage` (`person_id`,`day`);
