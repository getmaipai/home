PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_device_states` (
	`device_id` text PRIMARY KEY NOT NULL,
	`activity` text,
	`muted` integer,
	`tracking` integer,
	`media` text,
	`on_battery` integer,
	`battery_level` real,
	`daemon_version` text,
	`app_version` text,
	`motion` text,
	`put_down_count` integer,
	`motors_latched` text,
	`motors_stuck` integer,
	`motors_reboot_offer` text,
	`motors_reboot_answered` text,
	`thermal` text,
	`reported_at` text NOT NULL,
	FOREIGN KEY (`device_id`) REFERENCES `devices`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
INSERT INTO `__new_device_states`("device_id", "activity", "muted", "tracking", "media", "on_battery", "battery_level", "daemon_version", "app_version", "motion", "put_down_count", "motors_latched", "motors_stuck", "motors_reboot_offer", "motors_reboot_answered", "thermal", "reported_at") SELECT "device_id", "activity", "muted", "tracking", NULL, "on_battery", "battery_level", "daemon_version", "app_version", "motion", "put_down_count", "motors_latched", "motors_stuck", "motors_reboot_offer", "motors_reboot_answered", "thermal", "reported_at" FROM `device_states`;--> statement-breakpoint
DROP TABLE `device_states`;--> statement-breakpoint
ALTER TABLE `__new_device_states` RENAME TO `device_states`;--> statement-breakpoint
PRAGMA foreign_keys=ON;