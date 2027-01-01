CREATE TABLE `service_walls` (
	`id` text PRIMARY KEY NOT NULL,
	`service_id` text NOT NULL,
	`exit_id` text NOT NULL,
	`signal` text NOT NULL,
	`since` text NOT NULL,
	`until` text NOT NULL,
	`created_at` text NOT NULL,
	`hlc` text NOT NULL,
	`provenance` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `service_walls_service_id_unique` ON `service_walls` (`service_id`);