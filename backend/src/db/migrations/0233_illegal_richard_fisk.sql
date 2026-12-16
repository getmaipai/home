CREATE TABLE `reply_alert_cursors` (
	`account_id` text PRIMARY KEY NOT NULL,
	`last_uid` integer NOT NULL,
	FOREIGN KEY (`account_id`) REFERENCES `linked_accounts`(`id`) ON UPDATE no action ON DELETE cascade
);
