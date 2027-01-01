CREATE TABLE `video_account_outbox` (
	`id` text PRIMARY KEY NOT NULL,
	`person_id` text NOT NULL,
	`action` text NOT NULL,
	`remote_id` text NOT NULL,
	`status` text DEFAULT 'pending' NOT NULL,
	`error` text,
	`created_at` text NOT NULL,
	`finished_at` text,
	FOREIGN KEY (`person_id`) REFERENCES `people`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `video_account_outbox_person_status_idx` ON `video_account_outbox` (`person_id`,`status`);--> statement-breakpoint
CREATE TABLE `video_account_sync` (
	`person_id` text NOT NULL,
	`list` text NOT NULL,
	`remote_id` text NOT NULL,
	`title` text NOT NULL,
	`channel_id` text,
	`channel_title` text,
	`duration_seconds` real,
	`playlist_id` text,
	`media_item_id` text,
	`set_video_id` text,
	`collection_id` text,
	`added` integer DEFAULT false NOT NULL,
	`active` integer DEFAULT true NOT NULL,
	`updated_at` text NOT NULL,
	`hlc` text NOT NULL,
	PRIMARY KEY(`person_id`, `list`, `remote_id`),
	FOREIGN KEY (`person_id`) REFERENCES `people`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `video_account_sync_person_list_idx` ON `video_account_sync` (`person_id`,`list`);--> statement-breakpoint
CREATE TABLE `video_account_sync_state` (
	`person_id` text NOT NULL,
	`list` text NOT NULL,
	`complete` integer DEFAULT false NOT NULL,
	`checked_at` text,
	`error` text,
	PRIMARY KEY(`person_id`, `list`),
	FOREIGN KEY (`person_id`) REFERENCES `people`(`id`) ON UPDATE no action ON DELETE no action
);
