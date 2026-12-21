CREATE TABLE `robot_notices` (
	`id` text PRIMARY KEY NOT NULL,
	`device_id` text NOT NULL,
	`kind` text NOT NULL,
	`facts` text NOT NULL,
	`severity` text NOT NULL,
	`dedupe_key` text NOT NULL,
	`about_self` integer NOT NULL,
	`type_id` text NOT NULL,
	`expires_at` text NOT NULL,
	`fallback_at` text NOT NULL,
	`retry_after` text,
	`state` text NOT NULL,
	`created_at` text NOT NULL,
	`closed_at` text,
	FOREIGN KEY (`device_id`) REFERENCES `devices`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `robot_notices_device_key_idx` ON `robot_notices` (`device_id`,`dedupe_key`);