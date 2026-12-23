CREATE TABLE `memory_forgotten_facts` (
	`id` text PRIMARY KEY NOT NULL,
	`person_id` text NOT NULL,
	`key_hash` text NOT NULL,
	`space` text,
	`dims` integer,
	`preprocess` text,
	`vector` blob,
	`word_hashes` text DEFAULT '[]' NOT NULL,
	`subject_key` text,
	`forgotten_at` text NOT NULL,
	FOREIGN KEY (`person_id`) REFERENCES `people`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `memory_forgotten_facts_person_idx` ON `memory_forgotten_facts` (`person_id`,`forgotten_at`);
