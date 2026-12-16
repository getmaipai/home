CREATE TABLE `price_watches` (
	`id` text PRIMARY KEY NOT NULL,
	`person_id` text NOT NULL,
	`url` text NOT NULL,
	`label` text,
	`below` real NOT NULL,
	`currency` text,
	`status` text NOT NULL,
	`failures` integer NOT NULL,
	`observations` text NOT NULL,
	`created_at` text NOT NULL,
	`deleted_at` text,
	`provenance` text NOT NULL,
	`hlc` text NOT NULL,
	FOREIGN KEY (`person_id`) REFERENCES `people`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `price_watches_person_idx` ON `price_watches` (`person_id`);