CREATE TABLE `robot_status_history` (
	`id` text PRIMARY KEY NOT NULL,
	`device_id` text NOT NULL,
	`at` text NOT NULL,
	`seen_until` text NOT NULL,
	`kind` text NOT NULL,
	`online` integer NOT NULL,
	`power_state` text,
	`volts` real,
	`power_low` integer,
	`battery_level` real,
	`health_state` text,
	`health_note` text,
	`activity` text,
	`agent_version` text,
	`firmware_version` text,
	FOREIGN KEY (`device_id`) REFERENCES `devices`(`id`) ON UPDATE no action ON DELETE cascade
);--> statement-breakpoint
CREATE INDEX `robot_status_history_device_at_idx` ON `robot_status_history` (`device_id`,`at`);
