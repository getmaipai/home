ALTER TABLE `scheduled_tasks` ADD `always_notify` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `scheduled_tasks` ADD `last_result_hash` text;--> statement-breakpoint
ALTER TABLE `scheduled_tasks` ADD `last_result_text` text;--> statement-breakpoint
ALTER TABLE `scheduled_tasks` ADD `last_run_at` text;--> statement-breakpoint
ALTER TABLE `scheduled_tasks` ADD `last_outcome` text;
