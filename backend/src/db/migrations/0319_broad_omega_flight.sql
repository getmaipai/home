CREATE TABLE `coding_limit_readings` (
	`id` text PRIMARY KEY NOT NULL,
	`person_id` text NOT NULL,
	`agent` text NOT NULL,
	`reading` text NOT NULL,
	`read_at` text NOT NULL,
	`provenance` text NOT NULL,
	`hlc` text NOT NULL,
	FOREIGN KEY (`person_id`) REFERENCES `people`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `coding_limit_readings_person_agent` ON `coding_limit_readings` (`person_id`,`agent`);--> statement-breakpoint
CREATE TABLE `coding_outside_offs` (
	`id` text PRIMARY KEY NOT NULL,
	`person_id` text NOT NULL,
	`worker` text NOT NULL,
	`changed_at` text NOT NULL,
	`provenance` text NOT NULL,
	`hlc` text NOT NULL,
	FOREIGN KEY (`person_id`) REFERENCES `people`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `coding_outside_offs_person_worker` ON `coding_outside_offs` (`person_id`,`worker`);
