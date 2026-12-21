ALTER TABLE `errands` ADD `pending_answer` text;
--> statement-breakpoint
ALTER TABLE `errands` ADD `wait_started_at` text;
--> statement-breakpoint
ALTER TABLE `errands` ADD `waited_ms` integer DEFAULT 0 NOT NULL;
