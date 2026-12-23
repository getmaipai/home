CREATE TABLE `memory_review_items` (
	`id` text PRIMARY KEY NOT NULL,
	`person_id` text NOT NULL,
	`text` text NOT NULL,
	`evidence` text NOT NULL,
	`reason` text NOT NULL,
	`category` text NOT NULL,
	`tier` text NOT NULL,
	`importance` real NOT NULL,
	`sensitive` integer DEFAULT false NOT NULL,
	`offer_withheld` integer,
	`valid_from` text,
	`valid_to` text,
	`subject_name` text,
	`subject_kind` text,
	`source` text NOT NULL,
	`space` text,
	`dims` integer,
	`preprocess` text,
	`vector` blob,
	`created_at` text NOT NULL,
	`expires_at` text NOT NULL,
	FOREIGN KEY (`person_id`) REFERENCES `people`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `memory_review_items_person_idx` ON `memory_review_items` (`person_id`,`created_at`);
