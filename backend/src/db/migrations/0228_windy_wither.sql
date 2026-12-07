CREATE TABLE `change_journal` (
	`id` text PRIMARY KEY NOT NULL,
	`person_id` text NOT NULL,
	`batch_id` text,
	`action_id` text NOT NULL,
	`tool` text NOT NULL,
	`created_at` text NOT NULL,
	`expires_at` text NOT NULL,
	`used_at` text,
	`status` text NOT NULL,
	`entry_encrypted` text NOT NULL,
	FOREIGN KEY (`person_id`) REFERENCES `people`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `change_journal_person_created_idx` ON `change_journal` (`person_id`,`created_at`);