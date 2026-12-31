CREATE TABLE `diary_entries` (
	`day` text PRIMARY KEY NOT NULL,
	`lines` text NOT NULL,
	`created_at` text NOT NULL,
	`hlc` text NOT NULL
);
