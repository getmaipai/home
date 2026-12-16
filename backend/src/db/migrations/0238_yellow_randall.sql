CREATE TABLE `inbound_bindings` (
	`external_id` text PRIMARY KEY NOT NULL,
	`person_id` text NOT NULL,
	`conversation_id` text,
	`created_at` text NOT NULL,
	FOREIGN KEY (`person_id`) REFERENCES `people`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `inbound_cursor` (
	`id` integer PRIMARY KEY NOT NULL,
	`next_update` integer NOT NULL
);
