CREATE TABLE `tracker_ticks` (
	`id` text PRIMARY KEY NOT NULL,
	`tracker_id` text NOT NULL,
	`row_id` text NOT NULL,
	`column_id` text NOT NULL,
	`value` text NOT NULL,
	`person_id` text NOT NULL,
	`provenance` text NOT NULL,
	`hlc` text NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`tracker_id`) REFERENCES `trackers`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`person_id`) REFERENCES `people`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `tracker_ticks_tracker_idx` ON `tracker_ticks` (`tracker_id`,`hlc`);