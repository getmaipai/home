CREATE TABLE `spoken_alerts` (
	`event_key` text NOT NULL,
	`severity` text NOT NULL,
	`robot_id` text NOT NULL,
	`spoken_at` integer NOT NULL,
	`expires_at` integer NOT NULL,
	PRIMARY KEY(`event_key`, `severity`, `robot_id`)
);
