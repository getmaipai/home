ALTER TABLE `personal_watches` ADD `title` text;--> statement-breakpoint
ALTER TABLE `personal_watches` ADD `what_to_check` text;--> statement-breakpoint
ALTER TABLE `personal_watches` ADD `every_hours` integer DEFAULT 3 NOT NULL;--> statement-breakpoint
ALTER TABLE `personal_watches` ADD `daily_cap` integer DEFAULT 3 NOT NULL;--> statement-breakpoint
ALTER TABLE `personal_watches` ADD `last_checked_at` text;
