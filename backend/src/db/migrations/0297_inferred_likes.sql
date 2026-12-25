CREATE TABLE `inferred_likes` (
	`id` text PRIMARY KEY NOT NULL,
	`person_id` text NOT NULL,
	`payload_encrypted` text NOT NULL,
	`state` text DEFAULT 'inferred' NOT NULL,
	`first_kept_at` text NOT NULL,
	`last_asked_at` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`deleted_at` text,
	`hlc` text NOT NULL,
	FOREIGN KEY (`person_id`) REFERENCES `people`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `inferred_likes_person_idx` ON `inferred_likes` (`person_id`);
