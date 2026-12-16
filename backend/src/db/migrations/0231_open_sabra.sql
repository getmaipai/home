CREATE TABLE `place_landmarks` (
	`id` text PRIMARY KEY NOT NULL,
	`place_id` text NOT NULL,
	`thing_id` text,
	`class` text NOT NULL,
	`bearing_deg` real NOT NULL,
	`stability` real NOT NULL,
	`distinctiveness` real NOT NULL,
	`times_seen` integer NOT NULL,
	`times_missed` integer NOT NULL,
	`first_seen_at` text NOT NULL,
	`last_seen_at` text NOT NULL,
	`detail_encrypted` text NOT NULL,
	`source` text NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`hlc` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `place_landmarks_place_id_idx` ON `place_landmarks` (`place_id`);--> statement-breakpoint
CREATE TABLE `place_views` (
	`id` text PRIMARY KEY NOT NULL,
	`place_id` text NOT NULL,
	`yaw_deg` real NOT NULL,
	`pitch_deg` real NOT NULL,
	`light` text NOT NULL,
	`model_id` text NOT NULL,
	`model_sha256` text NOT NULL,
	`dim` integer NOT NULL,
	`embedding_encrypted` text NOT NULL,
	`source` text NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`hlc` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `place_views_place_id_idx` ON `place_views` (`place_id`);