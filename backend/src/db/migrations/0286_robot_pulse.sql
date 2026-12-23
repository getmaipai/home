ALTER TABLE `robot_status_history` ADD `posture` text;--> statement-breakpoint
ALTER TABLE `robot_status_history` ADD `docked` integer;--> statement-breakpoint
ALTER TABLE `robot_status_history` ADD `signal` text;--> statement-breakpoint
ALTER TABLE `robot_status_history` ADD `power_critical` integer;--> statement-breakpoint
ALTER TABLE `robot_status_history` ADD `reason` text;--> statement-breakpoint
CREATE TABLE `robot_status_daily` (
	`device_id` text NOT NULL,
	`day` text NOT NULL,
	`min_battery` real,
	`max_battery` real,
	`online_minutes` integer NOT NULL,
	`incidents` integer NOT NULL,
	PRIMARY KEY(`device_id`, `day`),
	FOREIGN KEY (`device_id`) REFERENCES `devices`(`id`) ON UPDATE no action ON DELETE cascade
);
