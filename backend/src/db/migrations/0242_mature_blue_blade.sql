CREATE TABLE `computer_access` (
	`id` text PRIMARY KEY NOT NULL,
	`person_id` text NOT NULL,
	`computer_id` text NOT NULL,
	`level` text NOT NULL,
	`folders` text NOT NULL,
	`approval` text DEFAULT 'ask_each' NOT NULL,
	`hub_data` integer DEFAULT false NOT NULL,
	`granted_by_person_id` text NOT NULL,
	`valid_from` text NOT NULL,
	`valid_to` text,
	`revoked_at` text,
	`provenance` text NOT NULL,
	`hlc` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`person_id`) REFERENCES `people`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`computer_id`) REFERENCES `coding_computers`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`granted_by_person_id`) REFERENCES `people`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
ALTER TABLE `coding_computers` RENAME COLUMN `person_id` TO `paired_by_person_id`;--> statement-breakpoint
ALTER TABLE `coding_computers` ADD `ceiling` text DEFAULT 'folders' NOT NULL;--> statement-breakpoint
ALTER TABLE `coding_computers` ADD `offered_folders` text;--> statement-breakpoint
ALTER TABLE `coding_computers` ADD `hub_host` integer DEFAULT false NOT NULL;--> statement-breakpoint
-- PC-GRANTS-01: a computer paired before grants keeps what its person had, asking each time.
INSERT INTO `computer_access` (`id`, `person_id`, `computer_id`, `level`, `folders`, `approval`, `hub_data`, `granted_by_person_id`, `valid_from`, `provenance`, `hlc`, `updated_at`)
SELECT 'cacc-' || substr(`id`, 3), `paired_by_person_id`, `id`, 'folders', '["*"]', 'ask_each', 0, COALESCE(`set_up_by_person_id`, `paired_by_person_id`), `created_at`, 'Migrated from pairing', `hlc`, `updated_at` FROM `coding_computers` WHERE `revoked_at` IS NULL;
