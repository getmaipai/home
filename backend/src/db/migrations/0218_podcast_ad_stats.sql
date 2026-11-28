CREATE TABLE `podcast_ad_skips` (
	`person_id` text NOT NULL,
	`media_item_id` text NOT NULL,
	`start_sec` integer NOT NULL,
	`kind` text NOT NULL,
	`seconds` integer NOT NULL,
	`skipped_at` text NOT NULL,
	PRIMARY KEY(`person_id`, `media_item_id`, `start_sec`),
	FOREIGN KEY (`person_id`) REFERENCES `people`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`media_item_id`) REFERENCES `media_items`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `podcast_ad_skips_at_idx` ON `podcast_ad_skips` (`skipped_at`);--> statement-breakpoint
ALTER TABLE `podcast_watch_episodes` ADD `requested` integer DEFAULT false NOT NULL;