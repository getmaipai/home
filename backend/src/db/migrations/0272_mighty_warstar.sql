CREATE TABLE `plates` (
	`id` text PRIMARY KEY NOT NULL,
	`text_hash` text NOT NULL,
	`text_encrypted` text NOT NULL,
	`label` text,
	`owner_id` text,
	`kind` text DEFAULT 'unknown' NOT NULL,
	`first_seen` text NOT NULL,
	`last_seen` text NOT NULL,
	`visits` integer DEFAULT 1 NOT NULL,
	`provenance` text NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`deleted_at` text,
	`hlc` text NOT NULL,
	FOREIGN KEY (`owner_id`) REFERENCES `people`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE UNIQUE INDEX `plates_text_hash_unique` ON `plates` (`text_hash`);