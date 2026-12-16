CREATE TABLE `coding_project_notes` (
	`id` text PRIMARY KEY NOT NULL,
	`person_id` text NOT NULL,
	`project` text NOT NULL,
	`text_encrypted` text,
	`previous_encrypted` text,
	`session_id` text NOT NULL,
	`updated_at` text NOT NULL,
	`deleted_at` text,
	`hlc` text NOT NULL,
	FOREIGN KEY (`person_id`) REFERENCES `people`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `coding_project_notes_person_project` ON `coding_project_notes` (`person_id`,`project`);