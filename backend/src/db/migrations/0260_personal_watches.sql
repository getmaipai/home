CREATE TABLE `personal_watches` (
	`id` text PRIMARY KEY NOT NULL,
	`person_id` text NOT NULL REFERENCES `people`(`id`) ON DELETE CASCADE,
	`source` text NOT NULL,
	`about` text NOT NULL,
	`from_filter` text,
	`status` text NOT NULL,
	`created_at` text NOT NULL,
	`next_check_at` text NOT NULL,
	`auth_notice_sent_at` text,
	`notices` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `personal_watches_person_idx` ON `personal_watches` (`person_id`);
--> statement-breakpoint
CREATE INDEX `personal_watches_due_idx` ON `personal_watches` (`status`,`next_check_at`);
