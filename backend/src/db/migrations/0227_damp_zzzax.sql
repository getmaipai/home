CREATE TABLE `mail_send_intents` (
	`id` text PRIMARY KEY NOT NULL,
	`person_id` text NOT NULL,
	`account_id` text NOT NULL,
	`message_id` text NOT NULL,
	`to_json` text NOT NULL,
	`started_at` text NOT NULL,
	`outcome` text,
	`settled_at` text,
	FOREIGN KEY (`person_id`) REFERENCES `people`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `mail_send_intents_person_idx` ON `mail_send_intents` (`person_id`,`started_at`);