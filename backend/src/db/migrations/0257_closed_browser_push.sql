CREATE TABLE `web_push_devices` (
	`id` text PRIMARY KEY NOT NULL,
	`person_id` text NOT NULL REFERENCES `people`(`id`) ON DELETE CASCADE,
	`device_id` text NOT NULL,
	`endpoint` text NOT NULL,
	`expires_at` text,
	`last_seen_at` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `web_push_devices_person_device_idx` ON `web_push_devices` (`person_id`,`device_id`);
--> statement-breakpoint
CREATE TABLE `web_push_presence` (
	`person_id` text PRIMARY KEY NOT NULL REFERENCES `people`(`id`) ON DELETE CASCADE,
	`seen_at` text NOT NULL
);
