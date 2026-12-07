ALTER TABLE `conversations` ADD `untrusted` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `conversations` ADD `private` integer DEFAULT false NOT NULL;