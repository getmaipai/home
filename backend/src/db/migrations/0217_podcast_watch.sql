CREATE TABLE `podcast_watch_episodes` (
	`source_id` text NOT NULL,
	`guid` text NOT NULL,
	`media_item_id` text,
	`enclosure_url` text,
	`state` text NOT NULL,
	`percent` integer,
	`file_sha256` text,
	`reason` text,
	`fix_action` text,
	`adopted` integer DEFAULT false NOT NULL,
	`updated_at` text NOT NULL,
	PRIMARY KEY(`source_id`, `guid`)
);
--> statement-breakpoint
CREATE TABLE `podcast_watches` (
	`feed_url` text PRIMARY KEY NOT NULL,
	`source_id` text,
	`want` text NOT NULL,
	`stack_watch_id` text,
	`interval_min` integer DEFAULT 60 NOT NULL,
	`registered_interval` integer,
	`backfill` integer DEFAULT 3 NOT NULL,
	`attempts` integer DEFAULT 0 NOT NULL,
	`last_error` text,
	`last_sync_at` text,
	`updated_at` text NOT NULL
);
