CREATE TABLE `linked_accounts` (
	`id` text PRIMARY KEY NOT NULL,
	`person_id` text NOT NULL,
	`provider` text NOT NULL,
	`account` text NOT NULL,
	`label` text,
	`auth` text NOT NULL,
	`verbs` text NOT NULL,
	`granted_scopes` text DEFAULT '[]' NOT NULL,
	`status` text NOT NULL,
	`expires_at` text,
	`last_checked_at` text,
	`secret_encrypted` text NOT NULL,
	`created_at` text NOT NULL,
	`revoked_at` text,
	`provenance` text NOT NULL,
	`hlc` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`person_id`) REFERENCES `people`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `linked_accounts_person_idx` ON `linked_accounts` (`person_id`);