CREATE TABLE `radio_recordings` (
	`job_id` text PRIMARY KEY NOT NULL,
	`person_id` text NOT NULL,
	`station_id` text NOT NULL,
	`station_name` text NOT NULL,
	`station_url` text NOT NULL,
	`output_dir` text NOT NULL,
	`started_at` text NOT NULL,
	`stop_at` text NOT NULL,
	`state` text DEFAULT 'active' NOT NULL,
	FOREIGN KEY (`person_id`) REFERENCES `people`(`id`) ON UPDATE no action ON DELETE cascade
);
