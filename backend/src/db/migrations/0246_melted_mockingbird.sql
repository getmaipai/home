CREATE TABLE `care_consents` (
	`id` text PRIMARY KEY NOT NULL,
	`scenario` text NOT NULL,
	`person_id` text NOT NULL,
	`given_by` text NOT NULL,
	`carers` text NOT NULL,
	`given_at` text NOT NULL,
	`withdrawn_at` text,
	`hlc` text NOT NULL,
	FOREIGN KEY (`person_id`) REFERENCES `people`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`given_by`) REFERENCES `people`(`id`) ON UPDATE no action ON DELETE no action
);
