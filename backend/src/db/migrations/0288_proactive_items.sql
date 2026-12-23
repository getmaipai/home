CREATE TABLE `proactive_items` (
	`id` text PRIMARY KEY NOT NULL,
	`device_id` text NOT NULL,
	`source` text NOT NULL,
	`fingerprint` text NOT NULL,
	`state_key` text NOT NULL,
	`tier` integer NOT NULL,
	`telling` text NOT NULL,
	`intent` text NOT NULL,
	`opener` text NOT NULL,
	`precursor` text DEFAULT 'none' NOT NULL,
	`label` text NOT NULL,
	`heard` integer NOT NULL,
	`said_at` text NOT NULL,
	`acknowledged_at` text,
	`dismissed_at` text,
	FOREIGN KEY (`device_id`) REFERENCES `devices`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `proactive_items_device_fp_idx` ON `proactive_items` (`device_id`,`fingerprint`);
--> statement-breakpoint
CREATE INDEX `proactive_items_said_idx` ON `proactive_items` (`said_at`);
--> statement-breakpoint
DROP TABLE IF EXISTS `spoken_alerts`;
