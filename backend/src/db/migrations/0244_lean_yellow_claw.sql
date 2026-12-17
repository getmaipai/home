CREATE TABLE `thing_memory` (
	`id` text PRIMARY KEY NOT NULL,
	`detail_encrypted` text NOT NULL,
	`embedding_encrypted` text NOT NULL,
	`model_id` text NOT NULL,
	`model_sha256` text NOT NULL,
	`dim` integer NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`hlc` text NOT NULL
);
