CREATE TABLE `coding_outside_sends` (
	`id` text PRIMARY KEY NOT NULL,
	`person_id` text NOT NULL,
	`session_id` text NOT NULL,
	`worker` text NOT NULL,
	`provider` text NOT NULL,
	`bytes` integer NOT NULL,
	`attachments` integer DEFAULT 0 NOT NULL,
	`at` text NOT NULL,
	`provenance` text NOT NULL,
	`hlc` text NOT NULL,
	FOREIGN KEY (`person_id`) REFERENCES `people`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `coding_outside_sends_person_at_idx` ON `coding_outside_sends` (`person_id`,`at`);--> statement-breakpoint
CREATE INDEX `coding_outside_sends_session_idx` ON `coding_outside_sends` (`session_id`);