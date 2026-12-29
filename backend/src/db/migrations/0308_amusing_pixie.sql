CREATE TABLE `care_cards` (
	`id` text PRIMARY KEY NOT NULL,
	`entity_id` text NOT NULL,
	`shared` integer DEFAULT false NOT NULL,
	`sealed` text,
	`source` text NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`deleted_at` text,
	`hlc` text NOT NULL,
	FOREIGN KEY (`entity_id`) REFERENCES `entities`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `care_cards_entity_live` ON `care_cards` (`entity_id`) WHERE deleted_at IS NULL;